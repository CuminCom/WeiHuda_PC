//! Read-only monthly iPortal ledger. No PT fallback here, and no caller-supplied account.

use super::life_step;
use chrono::{Months, NaiveDate};
use hnu_query::{
    cas::login::CasToken,
    iportal::{self, card::{CardTransactionDetail, TransactionType}, login::IPortalToken},
    pt::card::CardHistoryType,
};
use serde_json::{Value, json};
use std::{collections::HashMap, future::Future, time::Duration};
use tokio::time::{Instant, timeout_at};

const INVALID_MONTH: &str = "invalid-args: 查询月份无效。";
const PAGE_SIZE: u32 = 50;
const MAX_PAGES: u32 = 40;
const QUERY_BUDGET: Duration = Duration::from_secs(75);
const PAGE: &str = "card-record-page";
const PROTOCOL: &str = "life:card-record-page:protocol";
const FORMAT: &str = "life:card-record-page:format";

// The endpoint takes civil dates, not UTC timestamps. Both endpoints are in the month.
fn month_range(year: u16, month: u8) -> Result<(NaiveDate, NaiveDate), String> {
    if !(1000..=9998).contains(&year) { return Err(INVALID_MONTH.into()); }
    let first = NaiveDate::from_ymd_opt(year.into(), month.into(), 1).ok_or(INVALID_MONTH)?;
    let last = first.checked_add_months(Months::new(1)).and_then(|d| d.pred_opt()).ok_or(INVALID_MONTH)?;
    Ok((first, last))
}

pub(super) async fn history(
    cas: &CasToken, year: u16, month: u8, history_type: CardHistoryType,
) -> Result<Value, String> {
    let range = month_range(year, month)?;
    // life_step bounds each request to 30s. All pages share what is left of this budget.
    let deadline = Instant::now() + QUERY_BUDGET;
    let token = life_step("card-record-login", IPortalToken::acquire_by_cas_login(cas)).await?;
    let card = life_step("card-record-account", iportal::get_card_info(&token)).await?;
    // The pinned client embeds the account verbatim into a query parameter. Keep leading
    // zeroes and reject anything except URL-unreserved bytes, rather than rewriting the ID.
    if card.account.is_empty() || !card.account.bytes().all(|b| b.is_ascii_alphanumeric() || b"-._~".contains(&b)) {
        return Err("life:card-record-account:format".into());
    }
    let pages = collect_month(range, history_type, |page| {
        life_step(PAGE, iportal::get_card_transaction_records(
            &token, card.account.clone(), range.0, range.1, PAGE_SIZE, page,
        ))
    });
    timeout_at(deadline, pages).await.map_err(|_| "life:card-record-page:timeout")?
}

fn matches_type(wanted: CardHistoryType, kind: TransactionType) -> bool {
    use TransactionType::*;
    match kind {
        Consumption | QRCodeConsumption | Withholding => wanted == CardHistoryType::Consumption,
        Recharge => wanted == CardHistoryType::Recharge,
        Benefit | MoneyTransfer | EAccountOpening | HolderAccountOpening => false,
    }
}

fn yuan(cents: i128) -> Result<f64, String> {
    // Numeric JSON is consumed as binary64 in the UI. Within this conservative bound the
    // integer cast is exact and the rounding error after division is below half a cent.
    const MAX_CENTS: i128 = 1 << 52;
    if !(-MAX_CENTS..=MAX_CENTS).contains(&cents) { return Err(FORMAT.into()); }
    Ok(cents as f64 / 100.0)
}

async fn collect_month<F: Future<Output = Result<CardTransactionDetail, String>>>(
    (first, last): (NaiveDate, NaiveDate), wanted: CardHistoryType, mut fetch: impl FnMut(u32) -> F,
) -> Result<Value, String> {
    let mut declared_total = None;
    let mut seen_on_page = HashMap::new();
    let mut total_cents = 0i128;
    let mut items = Vec::new();

    for page in 1..=MAX_PAGES {
        // In the pinned parser an unknown transaction code fails the whole page. Never
        // skip a failed page (even for a type we are not showing), or expose its raw error.
        let detail = fetch(page).await?;
        let total = detail.total_count;
        let offset = (page - 1) * PAGE_SIZE;
        let remaining = total.checked_sub(offset).ok_or(PROTOCOL)?;
        // Validate the raw page before excluding card-management operations.
        if total > PAGE_SIZE * MAX_PAGES || *declared_total.get_or_insert(total) != total
            || detail.raw_page_count != remaining.min(PAGE_SIZE) as usize || detail.records.len() > detail.raw_page_count
            || detail.has_next_page != (remaining > PAGE_SIZE)
        {
            return Err(PROTOCOL.into());
        }
        for r in detail.records {
            if !(first..=last).contains(&r.pay_time.date()) { return Err(PROTOCOL.into()); }
            if matches_type(wanted, r.transaction_type) {
                total_cents += i128::from(r.transaction_amount);
                // Only expose the upstream balance snapshot, never reconstruct a balance
                // (particularly for withholding). Empty merchant names mean no location.
                let location = (!r.merchant_name.trim().is_empty()).then_some(&r.merchant_name);
                items.push(json!({
                    "date_time": r.pay_time, "name": r.transaction_name,
                    "amount": yuan(r.transaction_amount.into())?, "now_balance": yuan(r.card_balance.into())?,
                    "location": location,
                }));
            }
            // No upstream transaction ID. Preserve identical entries within a page; if
            // two pages overlap we cannot rule out a replay, so fail rather than dedupe.
            let key = (r.pay_time, r.transaction_type as u8, r.merchant_account, r.transaction_amount,
                       r.card_balance, r.transaction_name, r.merchant_name);
            if seen_on_page.insert(key, page).is_some_and(|previous| previous != page) {
                return Err(PROTOCOL.into());
            }
        }
        if !detail.has_next_page {
            return Ok(json!({"source":"iportal", "total": yuan(total_cents)?, "count": items.len(), "items": items}));
        }
    }
    Err(PROTOCOL.into())
}

#[cfg(test)]
mod tests {
    use super::*;
    use hnu_query::iportal::card::TransactionRecord;
    use std::future::ready;
    use super::TransactionType as T;

    fn record(kind: T, cents: i64, second: u32) -> TransactionRecord {
        TransactionRecord {
            transaction_type: kind, transaction_name: "测试交易".into(),
            merchant_name: "测试商户".into(), merchant_account: 9,
            pay_time: NaiveDate::from_ymd_opt(2024, 2, 29).unwrap().and_hms_opt(23, 59, second).unwrap(),
            transaction_amount: cents, card_balance: -7,
        }
    }

    fn page(total: u32, more: bool, rows: Vec<TransactionRecord>) -> CardTransactionDetail {
        CardTransactionDetail { total_count: total, has_next_page: more, raw_page_count:rows.len(), records: rows }
    }

    #[tokio::test]
    async fn maintenance_rows_count_toward_paging_but_never_toward_consumption(){
        let mut p=page(3,false,vec![record(T::Consumption,-125,1)]);p.raw_page_count=3;
        let r=run(CardHistoryType::Consumption,vec![Ok(p)]).await.unwrap();
        assert_eq!(r["count"],1);assert_eq!(r["total"],-1.25);
    }
    fn full_page() -> Vec<TransactionRecord> {
        (0..PAGE_SIZE).map(|s| record(T::Consumption, -1, s)).collect()
    }

    async fn run(
        wanted: CardHistoryType, replies: Vec<Result<CardTransactionDetail, String>>,
    ) -> Result<Value, String> {
        let mut replies = replies.into_iter().enumerate();
        let result = collect_month(month_range(2024, 2).unwrap(), wanted, |page_no| {
            let (index, reply) = replies.next().expect("unexpected extra page request");
            assert_eq!(page_no, index as u32 + 1);
            ready(reply)
        }).await;
        assert!(replies.next().is_none(), "stopped before the expected final request");
        result
    }

    #[test]
    fn inclusive_civil_month_including_leap_day_and_year_boundary() {
        for (year, month, end_day) in [(2024, 2, 29), (2025, 2, 28), (2026, 12, 31), (2027, 1, 31)] {
            let (first, last) = month_range(year, month).unwrap();
            assert_eq!(first, NaiveDate::from_ymd_opt(year.into(), month.into(), 1).unwrap());
            assert_eq!(last, NaiveDate::from_ymd_opt(year.into(), month.into(), end_day).unwrap());
        }
        for (y, m) in [(2024, 0), (2024, 13), (u16::MAX, 1)] { assert!(month_range(y, m).is_err()); }
    }

    #[tokio::test]
    async fn classified_signed_amounts_and_only_real_columns() {
        let mut rows = vec![record(T::Consumption, -10, 0), record(T::QRCodeConsumption, -20, 1),
                            record(T::Withholding, 1, 2), record(T::Recharge, 123, 3)];
        rows[0].merchant_name.clear();
        for ignored in [T::MoneyTransfer, T::Benefit, T::EAccountOpening, T::HolderAccountOpening] {
            rows.push(record(ignored, 500, 4));
        }
        let detail = page(rows.len() as u32, false, rows);
        let spent = run(CardHistoryType::Consumption, vec![Ok(detail.clone())]).await.unwrap();
        assert_eq!(spent["source"], "iportal");
        assert_eq!(spent["count"], 3);
        assert_eq!(spent["total"], json!(-0.29));
        assert_eq!(spent["items"][0], json!({"date_time":"2024-02-29T23:59:00", "name":"测试交易",
                    "amount":-0.10, "now_balance":-0.07, "location":null}));
        assert_eq!(spent["items"][2]["amount"], json!(0.01)); // direction is from the record, not its type
        let charged = run(CardHistoryType::Recharge, vec![Ok(detail)]).await.unwrap();
        assert_eq!(charged, json!({"source":"iportal", "count":1, "total":1.23, "items":[{
            "date_time":"2024-02-29T23:59:03", "name":"测试交易", "amount":1.23,
            "now_balance":-0.07, "location":"测试商户"}]}));
    }

    #[tokio::test]
    async fn both_empty_month_and_verified_filtered_empty_are_successes() {
        for detail in [page(0, false, vec![]), page(1, false, vec![record(T::MoneyTransfer, 99, 0)])] {
            let result = run(CardHistoryType::Recharge, vec![Ok(detail)]).await.unwrap();
            assert_eq!(result, json!({"source":"iportal", "count":0, "total":0.0, "items":[]}));
        }
    }

    #[tokio::test]
    async fn from_page_one_including_an_entire_page_with_no_matches() {
        let recharge = record(T::Recharge, -3, 0);
        let result = run(CardHistoryType::Recharge, vec![
            Ok(page(PAGE_SIZE + 2, true, full_page())),
            Ok(page(PAGE_SIZE + 2, false, vec![recharge.clone(), recharge])),
        ]).await.unwrap();
        assert_eq!(result["total"], json!(-0.06));
        assert_eq!(result["count"], 2); // identical entries *within* the last page are not deduplicated
        assert_eq!(result["items"].as_array().unwrap().len(), 2);
    }

    #[tokio::test]
    async fn inconsistent_or_excessive_pagination_is_not_an_empty_or_partial_month() {
        let first = page(PAGE_SIZE + 1, true, full_page());
        for replies in [
            vec![page(PAGE_SIZE * MAX_PAGES + 1, true, full_page())],
            vec![page(PAGE_SIZE + 1, false, full_page())],
            vec![page(PAGE_SIZE, true, full_page())],
            vec![page(0, false, vec![record(T::Benefit, 1, 0)])],
            vec![page(1, false, vec![])], // missing record or hidden card-management operation
            vec![first.clone(), page(PAGE_SIZE + 1, false, vec![])],
            vec![first.clone(), page(PAGE_SIZE + 2, false, vec![record(T::Benefit, 1, 0); 2])],
            vec![first.clone(), page(PAGE_SIZE + 1, false, vec![record(T::Consumption, -1, 0)])],
        ] {
            assert_eq!(run(CardHistoryType::Recharge, replies.into_iter().map(Ok).collect()).await.unwrap_err(), PROTOCOL);
        }
        // A later parse error (including an unknown code) or timeout invalidates the first page too.
        for error in [FORMAT, "life:card-record-page:timeout"] {
            let result = run(CardHistoryType::Consumption, vec![Ok(first.clone()), Err(error.into())]).await;
            assert_eq!(result.unwrap_err(), error);
        }
    }

    #[tokio::test]
    async fn out_of_month_even_if_filtered_or_unrepresentable_amount_is_an_error() {
        let mut outside = record(T::Benefit, 0, 0);
        outside.pay_time = NaiveDate::from_ymd_opt(2024, 3, 1).unwrap().and_hms_opt(0, 0, 0).unwrap();
        assert_eq!(run(CardHistoryType::Recharge, vec![Ok(page(1, false, vec![outside]))]).await.unwrap_err(), PROTOCOL);
        let huge = record(T::Recharge, i64::MAX, 0);
        let half = record(T::Recharge, 1_i64 << 52, 0);
        for rows in [vec![huge], vec![half.clone(), half]] {
            assert_eq!(run(CardHistoryType::Recharge, vec![Ok(page(rows.len() as u32, false, rows))]).await.unwrap_err(), FORMAT);
        }
    }
}
