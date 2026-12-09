//! Campus-net read schemas from hnu_query 5.2.2 (7892da98), its published
//! fixtures, and the existing desktop query contract. This module performs no I/O.

use chrono::{Datelike, NaiveDate, NaiveDateTime};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json, value::RawValue};
use url::Url;

const BASE: &str = "http://ll.hnu.edu.cn/api/v1/";
// The school history view requests five records per page.
const ORDER_ROWS: u32 = 5;
const MAX_ORDER_PAGES: u32 = 100;

#[derive(Debug)]
pub(super) enum Read {
    Usage,
    Orders(OrderPage),
    Month(NaiveDate),
    Day(NaiveDate),
    Overdue,
    Lock,
}

#[derive(Debug)]
pub(super) struct OrderPage {
    year: Option<u16>,
    number: u32,
    expected_total: Option<u32>,
}

pub(super) struct Report {
    pub(super) rows: Vec<Value>,
    pub(super) page: u32,
    pub(super) pages: u32,
    pub(super) total: u32,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct MonthArgs {
    year: u16,
    month: u8,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct DayArgs {
    year: u16,
    month: u8,
    day: u8,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct OrdersArgs {
    year: Option<u16>,
}

pub(super) fn request(op: &str, args: Value) -> Result<Read, &'static str> {
    fn date(year: u16, month: u8, day: u8) -> Result<NaiveDate, &'static str> {
        if !(1000..=9998).contains(&year) {
            return Err("invalid-args");
        }
        NaiveDate::from_ymd_opt(year.into(), month.into(), day.into()).ok_or("invalid-args")
    }

    if !args.is_object() {
        return Err("invalid-args");
    }
    match op {
        "net_month_detail" => {
            let a: MonthArgs = serde_json::from_value(args).map_err(|_| "invalid-args")?;
            Ok(Read::Month(date(a.year, a.month, 1)?))
        }
        "net_day_detail" => {
            let a: DayArgs = serde_json::from_value(args).map_err(|_| "invalid-args")?;
            Ok(Read::Day(date(a.year, a.month, a.day)?))
        }
        "net_orders" => {
            let filter: OrdersArgs = serde_json::from_value(args).map_err(|_| "invalid-args")?;
            if let Some(year) = filter.year {
                date(year, 1, 1)?;
            }
            Ok(Read::Orders(OrderPage { year: filter.year, number: 1, expected_total: None }))
        }
        "net_usage" | "net_overdue" | "net_lock" => {
            if !args.as_object().is_some_and(|object| object.is_empty()) {
                return Err("invalid-args");
            }
            Ok(match op {
                "net_usage" => Read::Usage,
                "net_overdue" => Read::Overdue,
                _ => Read::Lock,
            })
        }
        _ => Err("unsupported"),
    }
}

impl Read {
    pub(super) fn url(&self) -> Url {
        let path = match self {
            Self::Usage => "history/gettrafficinfobythismonth",
            Self::Orders(_) => "historyorder/getpagedlist",
            Self::Month(_) => "history/getfloatdetailbymonth",
            Self::Day(_) => "history/getfloatdetailbyday",
            Self::Overdue => "pay/getpayinfo",
            Self::Lock => "account/getuserinfo",
        };
        let mut url = Url::parse(&format!("{BASE}{path}")).expect("fixed campus-net URL");
        match self {
            Self::Orders(page) => {
                let mut query = url.query_pairs_mut();
                if let Some(year) = page.year {
                    query.append_pair("year", &year.to_string());
                }
                query.append_pair("rows", &ORDER_ROWS.to_string())
                    .append_pair("page", &page.number.to_string());
            }
            Self::Month(date) => {
                url.query_pairs_mut().append_pair("month", &format!("{:04}-{:02}", date.year(), date.month()));
            }
            Self::Day(date) => {
                url.query_pairs_mut().append_pair("day", &format!("{:04}{:02}{:02}", date.year(), date.month(), date.day()));
            }
            _ => {}
        }
        url
    }

    pub(super) fn stage(&self) -> &'static str {
        match self {
            Self::Usage => "net-usage",
            Self::Orders(_) => "net-orders",
            Self::Month(_) => "net-month",
            Self::Day(_) => "net-day",
            Self::Overdue => "net-overdue",
            Self::Lock => "net-lock",
        }
    }

    /// For bills, this is a complete-history shortcut for a confirmed single page.
    pub(super) fn decode(&self, body: &[u8]) -> Result<Value, &'static str> {
        if matches!(self, Self::Orders(_)) {
            let report = self.decode_orders_page(body)?;
            return if report.page == 1 && report.pages <= 1 {
                Ok(Value::Array(report.rows))
            } else {
                Err("pagination")
            };
        }
        let Envelope { data, .. } = envelope(body)?;
        match self {
            Self::Usage => {
                let mut usage: Usage = parse_data(data)?;
                for amount in [&mut usage.total_usage, &mut usage.upload_usage, &mut usage.download_usage] {
                    if amount.trim().is_empty() {
                        return Err("format");
                    }
                    if !amount.ends_with("GB") {
                        amount.push_str("GB");
                    }
                }
                serde_json::to_value(usage).map_err(|_| "format")
            }
            Self::Month(_) | Self::Day(_) => {
                serde_json::to_value(parse_data::<Detail>(data)?).map_err(|_| "format")
            }
            Self::Overdue => Ok(json!(parse_data::<Overdue>(data)?.total)),
            Self::Lock => Ok(json!(match parse_data::<Lock>(data)?.is_locked {
                0 => "Unlocked",
                1 => "Locked",
                _ => "Unknown",
            })),
            Self::Orders(_) => unreachable!(),
        }
    }

    /// The pinned getpagedlist fixture has top-level integer `pages` and `total`
    /// beside `data: []`. The upstream fetch omits page parameters, so its
    /// single fixture cannot establish all-history defaults. This adapter requires
    /// the server to honor `rows` and `page` and checks the reported page sizes
    /// and total. Publish the concatenated rows after the terminal page.
    pub(super) fn decode_orders_page(&self, body: &[u8]) -> Result<Report, &'static str> {
        let Self::Orders(page) = self else { return Err("unsupported"); };
        let Envelope { pages, total, data, .. } = envelope(body)?;
        let pages: u32 = page_metadata(&pages)?;
        let total: u32 = page_metadata(&total)?;
        let raw: Vec<Bill<'_>> = parse_data(data)?;
        let report = Report {
            rows: raw.into_iter().map(|bill| bill.into_row(page.year)).collect::<Result<_, _>>()?,
            page: page.number,
            pages,
            total,
        };
        page.validate(&report)?;
        Ok(report)
    }

    pub(super) fn next_orders_page(&self, report: &Report) -> Result<Option<Read>, &'static str> {
        let Self::Orders(page) = self else { return Err("unsupported"); };
        page.validate(report)?;
        Ok((report.page < report.pages).then(|| Self::Orders(OrderPage {
            year: page.year,
            number: report.page + 1,
            expected_total: Some(report.total),
        })))
    }
}

impl OrderPage {
    fn validate(&self, report: &Report) -> Result<(), &'static str> {
        let pages = report.total.div_ceil(ORDER_ROWS);
        let empty = report.total == 0 && report.pages <= 1;
        let remaining = report.total.saturating_sub((self.number - 1) * ORDER_ROWS);
        if report.page != self.number
            || self.expected_total.is_some_and(|total| total != report.total)
            || report.pages > MAX_ORDER_PAGES
            || (!empty && report.pages != pages)
            || self.number > report.pages.max(1)
            || report.rows.len() != remaining.min(ORDER_ROWS) as usize
        {
            return Err("pagination");
        }
        Ok(())
    }
}

#[derive(Deserialize)]
struct Envelope<'a> {
    code: i64,
    // Borrow the raw payload so byte counts never pass through an f64.
    // Tauri enables serde_json `raw_value` in the desktop dependency graph.
    #[serde(borrow)]
    data: Option<&'a RawValue>,
    #[serde(default)]
    pages: Value,
    #[serde(default)]
    total: Value,
}

fn envelope(body: &[u8]) -> Result<Envelope<'_>, &'static str> {
    let body = body.strip_prefix(b"\xef\xbb\xbf").unwrap_or(body);
    if body.iter().copied().find(|byte| !byte.is_ascii_whitespace()) == Some(b'<') {
        return Err("html");
    }
    let reply: Envelope<'_> = serde_json::from_slice(body).map_err(|_| "format")?;
    if reply.code != 0 {
        return Err("rejected");
    }
    Ok(reply)
}

fn parse_data<'a, T: Deserialize<'a>>(data: Option<&'a RawValue>) -> Result<T, &'static str> {
    let raw = data.ok_or("format")?;
    serde_json::from_str(raw.get()).map_err(|_| "format")
}

fn page_metadata(value: &Value) -> Result<u32, &'static str> {
    value.as_u64().and_then(|number| u32::try_from(number).ok()).ok_or("pagination")
}

#[derive(Deserialize, Serialize)]
struct Usage {
    #[serde(rename(deserialize = "allTraffic"))]
    total_usage: String,
    #[serde(rename(deserialize = "uploadTraffic"))]
    upload_usage: String,
    #[serde(rename(deserialize = "downloadTraffic"))]
    download_usage: String,
    #[serde(rename(deserialize = "allBasePackageAmount"))]
    base_package_amount: f64,
    #[serde(rename(deserialize = "basePackageUsed"))]
    base_package_usage: f64,
    #[serde(rename(deserialize = "basePackageUsedPer"))]
    base_package_usage_percentage: f64,
    #[serde(rename(deserialize = "surplusBasePackage"))]
    base_package_surplus: f64,
    #[serde(rename(deserialize = "allExtendPackageAmount"))]
    extend_package_amount: f64,
    #[serde(rename(deserialize = "extendPackageUsed"))]
    extend_package_usage: f64,
    #[serde(rename(deserialize = "extendPackageUsedPer"))]
    extend_package_usage_percentage: f64,
    #[serde(rename(deserialize = "surplusExtendPackage"))]
    extend_package_surplus: f64,
}

#[derive(Deserialize, Serialize)]
struct Detail {
    #[serde(rename(deserialize = "AllTotal"))]
    total: f64,
    #[serde(rename(deserialize = "AllUpload"))]
    upload: f64,
    #[serde(rename(deserialize = "AllDownload"))]
    download: f64,
    #[serde(rename(deserialize = "FloatDetailList"))]
    items: Vec<DetailItem>,
}

#[derive(Deserialize, Serialize)]
struct DetailItem {
    #[serde(rename(deserialize = "App"))]
    app: String,
    #[serde(rename(deserialize = "Total"))]
    total: f64,
    #[serde(rename(deserialize = "Download"))]
    download: f64,
    #[serde(rename(deserialize = "Upload"))]
    upload: f64,
    #[serde(rename(deserialize = "Per"))]
    percentage: f64,
}

#[derive(Deserialize)]
struct Overdue {
    #[serde(rename = "Total")]
    total: f64,
}

#[derive(Deserialize)]
struct Lock {
    #[serde(rename = "IsLocked")]
    is_locked: i64,
}

#[derive(Deserialize)]
struct Bill<'a> {
    #[serde(rename = "Month")]
    time: String,
    #[serde(rename = "Download", borrow)]
    download_usage: Option<&'a RawValue>,
    #[serde(rename = "Upload", borrow)]
    upload_usage: Option<&'a RawValue>,
    #[serde(rename = "Total", borrow)]
    total_usage_bytes: Option<&'a RawValue>,
    #[serde(rename = "RealOverTraffic")]
    over_usage: f64,
    #[serde(rename = "ShouldPay")]
    should_pay: f64,
    #[serde(rename = "UpdateTime")]
    update_time: String,
}

impl Bill<'_> {
    fn into_row(self, year: Option<u16>) -> Result<Value, &'static str> {
        let period = NaiveDate::parse_from_str(&format!("{}-01", self.time), "%Y-%m-%d")
            .map_err(|_| "format")?;
        if year.is_some_and(|year| period.year() != i32::from(year)) {
            return Err("pagination");
        }
        let update_time = NaiveDateTime::parse_from_str(&self.update_time, "%Y-%m-%d %H:%M:%S")
            .map_err(|_| "format")?;
        // In the pinned fixture, `Total` is in bytes like `Upload` and `Download`.
        let mut row = json!({
            "time": self.time,
            "download_usage": self.download_usage.map(byte_count).transpose()?,
            "upload_usage": self.upload_usage.map(byte_count).transpose()?,
            "over_usage": self.over_usage,
            "should_pay": self.should_pay,
            "update_time": update_time,
        });
        if let Some(total) = self.total_usage_bytes {
            row["total_usage_bytes"] = json!(byte_count(total)?);
        }
        Ok(row)
    }
}

fn byte_count(value: &RawValue) -> Result<u64, &'static str> {
    // The API sends decimals such as 0.0. Parse the JSON number's digits before
    // any float conversion so a fractional byte or a large integer stays exact.
    let raw = value.get();
    if let Ok(number) = raw.parse::<u64>() {
        return Ok(number);
    }
    let (negative, raw) = raw.strip_prefix('-').map_or((false, raw), |s| (true, s));
    let (mantissa, exponent) = raw.split_once(['e', 'E']).unwrap_or((raw, "0"));
    let (whole, fraction) = mantissa.split_once('.').unwrap_or((mantissa, ""));
    if whole.is_empty() || !whole.bytes().chain(fraction.bytes()).all(|c| c.is_ascii_digit()) {
        return Err("format");
    }
    let digits = format!("{whole}{fraction}");
    let digits = digits.trim_start_matches('0');
    if digits.is_empty() {
        return Ok(0);
    }
    if negative {
        return Err("format");
    }
    let significant = digits.trim_end_matches('0');
    let trailing_zeros = i64::try_from(digits.len() - significant.len()).map_err(|_| "format")?;
    let fraction_len = i64::try_from(fraction.len()).map_err(|_| "format")?;
    let exponent = exponent.parse::<i64>().map_err(|_| "format")?;
    let zeros = exponent.checked_add(trailing_zeros - fraction_len).ok_or("format")?;
    if !(0..20).contains(&zeros) {
        return Err("format");
    }
    let number = significant.parse::<u64>().map_err(|_| "format")?;
    number.checked_mul(10_u64.pow(zeros as u32)).ok_or("format")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn body(data: Value) -> Vec<u8> {
        serde_json::to_vec(&json!({"code": 0, "data": data})).unwrap()
    }

    fn bill() -> Value {
        json!({"Month":"2024-02", "Download":0.0, "Total":0.0,
            "RealOverTraffic":0.0, "ShouldPay":0.0, "UpdateTime":"2024-03-01 01:02:03"})
    }

    fn bills(pages: u32, total: u32, data: Vec<Value>) -> Vec<u8> {
        serde_json::to_vec(&json!({"code":0, "pages":pages, "total":total, "data":data})).unwrap()
    }

    #[test]
    fn urls_and_stages_follow_the_read_contract() {
        for (op, args, stage, suffix) in [
            ("net_usage", json!({}), "net-usage", "history/gettrafficinfobythismonth"),
            ("net_orders", json!({}), "net-orders", "historyorder/getpagedlist?rows=5&page=1"),
            ("net_orders", json!({"year":2024}), "net-orders", "historyorder/getpagedlist?year=2024&rows=5&page=1"),
            ("net_month_detail", json!({"year":2024,"month":2}), "net-month", "history/getfloatdetailbymonth?month=2024-02"),
            ("net_day_detail", json!({"year":2024,"month":2,"day":29}), "net-day", "history/getfloatdetailbyday?day=20240229"),
            ("net_overdue", json!({}), "net-overdue", "pay/getpayinfo"),
            ("net_lock", json!({}), "net-lock", "account/getuserinfo"),
        ] {
            let read = request(op, args).unwrap();
            assert_eq!(read.stage(), stage);
            assert_eq!(read.url().as_str(), format!("{BASE}{suffix}"));
        }
        for (op, args) in [
            ("net_usage", json!([])),
            ("net_orders", json!({"page":2})),
            ("net_orders", json!({"year":9999})),
            ("net_orders", json!({"year":"2026"})),
            ("net_month_detail", json!({"year":2024,"month":2,"day":1})),
            ("net_month_detail", json!({"year":9999,"month":2})),
            ("net_month_detail", json!({"year":2024,"month":13})),
            ("net_day_detail", json!({"year":2025,"month":2,"day":29})),
            ("net_day_detail", json!({"year":"2024","month":2,"day":29})),
        ] {
            assert_eq!(request(op, args).unwrap_err(), "invalid-args");
        }
        assert_eq!(request("net_unknown", json!({})).unwrap_err(), "unsupported");
    }

    #[test]
    fn usage_preserves_display_strings_and_package_units() {
        let usage = request("net_usage", json!({})).unwrap();
        let mut data = json!({"allTraffic":"1.25GB", "uploadTraffic":"0", "downloadTraffic":"1.25",
            "allBasePackageAmount":10, "basePackageUsed":1.25, "basePackageUsedPer":12.5,
            "surplusBasePackage":8.75, "allExtendPackageAmount":0, "extendPackageUsed":0,
            "extendPackageUsedPer":0, "surplusExtendPackage":0});
        assert_eq!(usage.decode(&body(data.clone())), Ok(json!({
            "total_usage":"1.25GB", "upload_usage":"0GB", "download_usage":"1.25GB",
            "base_package_amount":10.0, "base_package_usage":1.25, "base_package_usage_percentage":12.5,
            "base_package_surplus":8.75, "extend_package_amount":0.0, "extend_package_usage":0.0,
            "extend_package_usage_percentage":0.0, "extend_package_surplus":0.0
        })));
        data.as_object_mut().unwrap().remove("uploadTraffic");
        assert_eq!(usage.decode(&body(data)), Err("format"));
    }

    #[test]
    fn details_preserve_totals_and_empty_lists() {
        let month = request("net_month_detail", json!({"year":2024,"month":2})).unwrap();
        let day = request("net_day_detail", json!({"year":2024,"month":2,"day":29})).unwrap();
        let data = body(json!({"AllTotal":1.25,"AllUpload":0,"AllDownload":1.25,
            "FloatDetailList":[{"App":"Synthetic App", "Total":1.25, "Upload":0, "Download":1.25, "Per":100}]}));
        let expected = json!({"total":1.25,"upload":0.0,"download":1.25,
            "items":[{"app":"Synthetic App","total":1.25,"upload":0.0,"download":1.25,"percentage":100.0}]});
        assert_eq!(month.decode(&data), Ok(expected.clone()));
        assert_eq!(day.decode(&data), Ok(expected));
        assert_eq!(day.decode(&body(json!({"AllTotal":0,"AllUpload":0,"AllDownload":0,"FloatDetailList":[]}))),
            Ok(json!({"total":0.0,"upload":0.0,"download":0.0,"items":[]})));
        assert_eq!(day.decode(&body(json!({"AllTotal":0,"AllUpload":0,"AllDownload":0}))), Err("format"));
    }

    #[test]
    fn status_checks_precede_payload_and_errors_are_fixed() {
        let overdue = request("net_overdue", json!({})).unwrap();
        assert_eq!(overdue.decode(b"\xef\xbb\xbf \r\n <!doctype html>synthetic-private"), Err("html"));
        assert_eq!(overdue.decode(br#"{"code":5,"data":{"Total":0},"msg":"synthetic-private"}"#), Err("rejected"));
        for data in [br#"{"code":"0","data":{"Total":0}}"#.as_slice(), br#"{"data":{"Total":0}}"#, b"\xff", br#"{"code":0}"#] {
            assert_eq!(overdue.decode(data), Err("format"));
        }
        assert_eq!(overdue.decode(&body(json!({"Total":0}))), Ok(json!(0.0)));
        assert_eq!(overdue.decode(&body(json!({"Total":null}))), Err("format"));
        let lock = request("net_lock", json!({})).unwrap();
        for (code, text) in [(0,"Unlocked"), (1,"Locked"), (4,"Unknown")] {
            assert_eq!(lock.decode(&body(json!({"IsLocked":code,"UserCode":"synthetic-private"}))), Ok(json!(text)));
        }
        assert_eq!(lock.decode(&body(json!({}))), Err("format"));
    }

    #[test]
    fn bill_counts_preserve_zero_absence_and_exact_integers() {
        let orders = request("net_orders", json!({})).unwrap();
        let expected = json!([{"time":"2024-02", "download_usage":0, "upload_usage":null, "total_usage_bytes":0,
            "over_usage":0.0, "should_pay":0.0,"update_time":"2024-03-01T01:02:03"}]);
        assert_eq!(orders.decode(&bills(1, 1, vec![bill()])), Ok(expected));
        for value in [json!(-1), json!(0.1), json!("0"), json!(18446744073709551616.0)] {
            let mut row = bill();
            row["Upload"] = value;
            assert_eq!(orders.decode(&bills(1, 1, vec![row])), Err("format"));
        }
        let mut row = bill();
        row["Upload"] = json!(9_007_199_254_740_993u64);
        assert_eq!(orders.decode(&bills(1, 1, vec![row])).unwrap()[0]["upload_usage"], 9_007_199_254_740_993u64);
        assert_eq!(orders.decode(&bills(0, 0, vec![])), Ok(json!([])));
    }

    #[test]
    fn bill_total_is_exact_optional_and_never_inferred() {
        let orders = request("net_orders", json!({})).unwrap();
        let make_body = |field: &str| {
            format!(r#"{{"code":0,"pages":1,"total":1,"data":[{{"Month":"2024-02",
                "RealOverTraffic":0,"ShouldPay":0,"UpdateTime":"2024-03-01 01:02:03",
                "Download":4,"Upload":6{field}}}]}}"#)
        };
        for (token, expected) in [
            ("0.0", 0),
            ("17", 17),
            ("1.250E+3", 1250),
            ("9007199254740993.0", 9_007_199_254_740_993),
            ("18446744073709551615.00", u64::MAX),
        ] {
            let response = make_body(&format!(r#", "Total":{token}"#));
            let output = orders.decode(response.as_bytes()).unwrap();
            assert_eq!(output[0]["total_usage_bytes"].as_u64(), Some(expected));
            assert!(output[0].get("total_usage").is_none());
        }
        for field in ["", r#", "Total":null"#] {
            let response = make_body(field);
            assert!(orders.decode(response.as_bytes()).unwrap()[0].get("total_usage_bytes").is_none());
        }
        for token in ["-1", "0.01", "9007199254740993.1", "18446744073709551616.0", "1e-999", r#""0""#] {
            let response = make_body(&format!(r#", "Total":{token}"#));
            assert_eq!(orders.decode(response.as_bytes()), Err("format"));
        }
    }

    #[test]
    fn pagination_rejects_truncation_changed_totals_and_excess_pages() {
        let orders = request("net_orders", json!({"year":2024})).unwrap();
        let page1 = bills(2, ORDER_ROWS + 1, vec![bill(); ORDER_ROWS as usize]);
        assert_eq!(orders.decode(&page1), Err("pagination"));
        let report1 = orders.decode_orders_page(&page1).unwrap();
        assert_eq!((report1.page, report1.pages, report1.total), (1, 2, ORDER_ROWS + 1));
        let next = orders.next_orders_page(&report1).unwrap().unwrap();
        assert_eq!(next.url().query(), Some("year=2024&rows=5&page=2"));
        let page2 = bills(2, ORDER_ROWS + 1, vec![bill()]);
        let report2 = next.decode_orders_page(&page2).unwrap();
        let mut wrong_year = bill();
        wrong_year["Month"] = json!("2025-02");
        assert_eq!(next.decode_orders_page(&bills(2, ORDER_ROWS + 1, vec![wrong_year])).err(), Some("pagination"));
        assert_eq!(report2.page, 2);
        assert!(next.next_orders_page(&report2).unwrap().is_none());
        assert_eq!(next.decode(&page2), Err("pagination"));
        for response in [
            body(json!([bill()])),
            bills(1, 2, vec![bill()]),
            bills(MAX_ORDER_PAGES + 1, (MAX_ORDER_PAGES + 1) * ORDER_ROWS, vec![bill(); ORDER_ROWS as usize]),
        ] {
            assert_eq!(orders.decode(&response), Err("pagination"));
        }
        assert_eq!(
            next.decode_orders_page(&bills(2, ORDER_ROWS + 2, vec![bill(); 2])).err(),
            Some("pagination")
        );
    }
}
