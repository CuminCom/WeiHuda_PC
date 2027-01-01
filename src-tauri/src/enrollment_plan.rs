use serde::{Deserialize, Serialize};
use std::collections::HashSet;

const PREPARE_BEFORE_MS: u64 = 25_000;
const RUN_LIMIT_MS: u64 = 300_000;
const MAX_SECTIONS: usize = 50;

type PlanResult<T> = Result<T, &'static str>;

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct PlanOwner {
    pub account: String,
    pub session_generation: u64,
    pub plugin_id: String,
    pub plugin_version: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Request {
    pub sections: Vec<String>,
    pub start_ms: u64,
}

pub(crate) struct PreparedPlan {
    owner: PlanOwner,
    request: Request,
    end_ms: u64,
    revision: u64,
}

impl PreparedPlan {
    pub fn sections(&self) -> &[String] {
        &self.request.sections
    }

    pub fn start_ms(&self) -> u64 {
        self.request.start_ms
    }

    pub fn end_ms(&self) -> u64 {
        self.end_ms
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct PlanId(u64);

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub(crate) enum Phase {
    #[default]
    Idle,
    Waiting,
    Preparing,
    Running,
    Completed,
    Cancelled,
    Stopped,
}

impl Phase {
    fn active(self) -> bool {
        matches!(self, Self::Waiting | Self::Preparing | Self::Running)
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub(crate) enum Status {
    Pending,
    Processing,
    Selected,
    Full,
    SameCourse,
    Conflict,
    ScheduleUnknown,
    CreditLimit,
    Rejected,
    Unconfirmed,
    NotAttempted,
}

#[derive(Clone, Debug, Serialize)]
pub(crate) struct Row {
    pub id: String,
    pub status: Status,
}

#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Snapshot {
    pub phase: Phase,
    pub rows: Vec<Row>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub start_ms: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub end_ms: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub message: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub credit_limit: Option<f64>,
}

#[derive(Debug)]
pub(crate) enum AttemptOutcome {
    Selected,
    Full,
    SameCourse,
    Conflict,
    ScheduleUnknown,
    CreditLimit(Option<f64>),
    RoundClosed,
    Rejected,
    Unconfirmed,
}

#[derive(Clone, Copy, Debug)]
pub(crate) enum StopReason {
    RoundClosed,
    LoginRequired,
    SessionUnavailable,
    Deadline,
    TransportFailed,
    PluginPolicyUnavailable,
}

impl StopReason {
    pub(crate) fn message(self) -> &'static str {
        match self {
            Self::RoundClosed => "当前选课轮次未开放或已结束。",
            Self::LoginRequired => "学校要求重新登录或完成验证。",
            Self::SessionUnavailable => "无法建立当前账号的选课会话。",
            Self::Deadline => "计划已到达最晚结束时间。",
            Self::TransportFailed => "无法确认学校选课系统状态。",
            Self::PluginPolicyUnavailable => "当前插件未提供可用的选课规则，请在插件中心检查更新。",
        }
    }
}

struct Plan {
    id: PlanId,
    owner: PlanOwner,
    snapshot: Snapshot,
    start_ms: u64,
    end_ms: u64,
    next: usize,
    attempt: Option<Attempt>,
}

struct Attempt {
    row: usize,
    dispatched: bool,
}

impl Plan {
    fn finish(&mut self, phase: Phase, message: &'static str) {
        self.snapshot.phase = phase;
        self.snapshot.message = Some(message);
        if let Some(attempt) = self.attempt.take() {
            self.snapshot.rows[attempt.row].status = if attempt.dispatched {
                Status::Unconfirmed
            } else {
                Status::NotAttempted
            };
        }
        for row in &mut self.snapshot.rows[self.next..] {
            row.status = Status::NotAttempted;
        }
    }

    fn check_deadline(&mut self, now_ms: u64) -> PlanResult<()> {
        if now_ms >= self.end_ms {
            let reason = StopReason::Deadline.message();
            self.finish(Phase::Stopped, reason);
            return Err(reason);
        }
        Ok(())
    }
}

#[derive(Default)]
pub(crate) struct PlanBook {
    latest: Option<Plan>,
    revision: u64,
    mutating_plugins: HashSet<String>,
}

impl PlanBook {
    pub fn prepare(&self, owner: PlanOwner, request: Request, now_ms: u64) -> PlanResult<PreparedPlan> {
        if self.mutating_plugins.contains(&owner.plugin_id) {
            return Err("插件设置正在变更，请稍后重新确认计划。");
        }
        if self.latest.as_ref().is_some_and(|plan| plan.snapshot.phase.active()) {
            return Err("已有选课计划在运行，请先取消原计划。");
        }
        let end_ms = request.start_ms.checked_add(RUN_LIMIT_MS)
            .filter(|_| request.start_ms > now_ms)
            .ok_or("开放时间须晚于当前时间。")?;
        if request.sections.is_empty() || request.sections.len() > MAX_SECTIONS {
            return Err("请选择 1–50 个教学班。");
        }
        let mut unique = HashSet::with_capacity(request.sections.len());
        if !request.sections.iter().all(|id| valid_section(id) && unique.insert(id)) {
            return Err("教学班编号无效或重复，请核对。");
        }
        Ok(PreparedPlan { owner, request, end_ms, revision: self.revision })
    }

    pub fn arm(&mut self, prepared: PreparedPlan, current_owner: &PlanOwner, now_ms: u64) -> PlanResult<PlanId> {
        if prepared.revision != self.revision || &prepared.owner != current_owner {
            return Err("账号、插件或计划已变更，请重新确认。");
        }
        if prepared.start_ms() <= now_ms {
            return Err("开放时间已过，请重新设置。");
        }
        self.revision = self.revision.checked_add(1).ok_or("无法创建选课计划。")?;
        let id = PlanId(self.revision);
        let start_ms = prepared.start_ms();
        let end_ms = prepared.end_ms();
        let rows = prepared.request.sections.into_iter().map(|id| Row { id, status: Status::Pending }).collect();
        self.latest = Some(Plan {
            id, owner: prepared.owner, start_ms, end_ms, next: 0, attempt: None,
            snapshot: Snapshot {
                phase: Phase::Waiting, rows, start_ms: Some(start_ms), end_ms: Some(end_ms),
                ..Snapshot::default()
            },
        });
        Ok(id)
    }

    pub fn snapshot(&self, owner: &PlanOwner) -> Snapshot {
        self.latest.as_ref().filter(|plan| &plan.owner == owner)
            .map(|plan| plan.snapshot.clone()).unwrap_or_default()
    }

    pub fn active_id(&self, owner: &PlanOwner) -> Option<PlanId> {
        self.latest.as_ref().filter(|plan| &plan.owner == owner && plan.snapshot.phase.active())
            .map(|plan| plan.id)
    }

    pub fn is_active(&self, plugin_id: &str) -> bool {
        self.latest.as_ref().is_some_and(|plan| plan.owner.plugin_id == plugin_id && plan.snapshot.phase.active())
    }

    pub fn reserve_plugin_mutation(
        &mut self,
        plugin_id: &str,
        cancel_active: bool,
    ) -> PlanResult<Option<(PlanOwner, Snapshot)>> {
        if !self.mutating_plugins.insert(plugin_id.to_owned()) {
            return Err("插件当前正在更新或变更权限。");
        }
        if !cancel_active && self.is_active(plugin_id) {
            self.mutating_plugins.remove(plugin_id);
            return Err("plugin-plan-active: 请先取消选课计划，再更改此插件。");
        }
        let Some(revision) = self.revision.checked_add(1) else {
            self.mutating_plugins.remove(plugin_id);
            return Err("无法校验插件变更。");
        };
        self.revision = revision;
        if let Some(plan) = self.latest.as_mut().filter(|plan| plan.owner.plugin_id == plugin_id && plan.snapshot.phase.active()) {
            plan.finish(Phase::Cancelled, "插件已停用或卸载，后续提交已取消。已发出的请求不会撤回。");
            return Ok(Some((plan.owner.clone(), plan.snapshot.clone())));
        }
        Ok(None)
    }

    pub fn release_plugin_mutation(&mut self, plugin_id: &str) {
        self.mutating_plugins.remove(plugin_id);
    }

    pub fn prepare_session(&mut self, owner: &PlanOwner, id: PlanId, now_ms: u64) -> PlanResult<bool> {
        let plan = self.active(owner, id)?;
        plan.check_deadline(now_ms)?;
        if plan.snapshot.phase != Phase::Waiting || now_ms < plan.start_ms.saturating_sub(PREPARE_BEFORE_MS) {
            return Ok(false);
        }
        plan.snapshot.phase = Phase::Preparing;
        Ok(true)
    }

    pub fn begin_attempt(&mut self, owner: &PlanOwner, id: PlanId, now_ms: u64) -> PlanResult<Option<String>> {
        let plan = self.active(owner, id)?;
        plan.check_deadline(now_ms)?;
        if now_ms < plan.start_ms {
            return Ok(None);
        }
        if !matches!(plan.snapshot.phase, Phase::Preparing | Phase::Running) || plan.attempt.is_some() {
            return Err("选课计划当前不能开始新的教学班。");
        }
        plan.snapshot.phase = Phase::Running;
        if let Some(row) = plan.snapshot.rows.get_mut(plan.next) {
            let index = plan.next;
            plan.next += 1;
            row.status = Status::Processing;
            plan.attempt = Some(Attempt { row: index, dispatched: false });
            return Ok(Some(row.id.clone()));
        }
        plan.finish(Phase::Completed, "计划已结束。");
        Ok(None)
    }

    pub fn authorize_dispatch(&mut self, owner: &PlanOwner, id: PlanId, section: &str, now_ms: u64) -> PlanResult<()> {
        let plan = self.active(owner, id)?;
        plan.check_deadline(now_ms)?;
        if now_ms < plan.start_ms {
            return Err("选课开始时间尚未到达。");
        }
        let attempt = plan.attempt.as_mut().filter(|attempt| {
            !attempt.dispatched && plan.snapshot.rows[attempt.row].id == section
        }).ok_or("此教学班没有可用的提交授权。")?;
        attempt.dispatched = true;
        Ok(())
    }

    pub fn complete_attempt(&mut self, owner: &PlanOwner, id: PlanId, section: &str, outcome: AttemptOutcome) -> PlanResult<()> {
        let plan = self.active(owner, id)?;
        let attempt = plan.attempt.as_ref().filter(|attempt| plan.snapshot.rows[attempt.row].id == section)
            .ok_or("回执与当前教学班不匹配。")?;
        if !attempt.dispatched && matches!(outcome, AttemptOutcome::Selected | AttemptOutcome::CreditLimit(_) | AttemptOutcome::RoundClosed | AttemptOutcome::Unconfirmed) {
            return Err("教学班尚未提交，无法记录提交回执。");
        }
        let status = match outcome {
            AttemptOutcome::Selected => Status::Selected,
            AttemptOutcome::Full => Status::Full,
            AttemptOutcome::SameCourse => Status::SameCourse,
            AttemptOutcome::Conflict => Status::Conflict,
            AttemptOutcome::ScheduleUnknown => Status::ScheduleUnknown,
            AttemptOutcome::CreditLimit(limit) => {
                plan.snapshot.credit_limit = limit.filter(|value| value.is_finite() && *value >= 0.0);
                Status::CreditLimit
            }
            AttemptOutcome::Rejected | AttemptOutcome::RoundClosed => Status::Rejected,
            AttemptOutcome::Unconfirmed => Status::Unconfirmed,
        };
        plan.snapshot.rows[attempt.row].status = status;
        plan.attempt = None;
        if matches!(outcome, AttemptOutcome::RoundClosed) {
            plan.finish(Phase::Stopped, StopReason::RoundClosed.message());
            return Ok(());
        }
        match status {
            Status::CreditLimit => plan.finish(Phase::Stopped, "已超过学校学分上限。"),
            Status::Unconfirmed => plan.finish(Phase::Stopped, "结果待核对，已停止后续提交。"),
            _ if plan.next == plan.snapshot.rows.len() => plan.finish(Phase::Completed, "计划已结束。"),
            _ => {}
        }
        Ok(())
    }

    pub fn cancel(&mut self, owner: &PlanOwner, id: PlanId) -> PlanResult<()> {
        self.active(owner, id)?.finish(Phase::Cancelled, "计划已取消。");
        Ok(())
    }

    pub fn cancel_all(&mut self) -> Option<(PlanOwner, Snapshot)> {
        self.revision = self.revision.saturating_add(1);
        if let Some(plan) = self.latest.as_mut().filter(|plan| plan.snapshot.phase.active()) {
            plan.finish(Phase::Cancelled, "计划已取消。");
            return Some((plan.owner.clone(), plan.snapshot.clone()));
        }
        None
    }

    pub fn stop(&mut self, owner: &PlanOwner, id: PlanId, reason: StopReason) -> Option<Snapshot> {
        let plan = self.latest.as_mut().filter(|plan| plan.id == id && &plan.owner == owner)?;
        if plan.snapshot.phase.active() {
            plan.finish(Phase::Stopped, reason.message());
        }
        // A deadline check can terminate the plan before the worker saves the outcome.
        (plan.snapshot.phase == Phase::Stopped).then(|| plan.snapshot.clone())
    }

    fn active(&mut self, owner: &PlanOwner, id: PlanId) -> PlanResult<&mut Plan> {
        self.latest.as_mut().filter(|plan| plan.id == id && &plan.owner == owner && plan.snapshot.phase.active())
            .ok_or("此选课计划已结束或不属于当前会话。")
    }
}

fn valid_section(id: &str) -> bool {
    id.len() <= 128 && id.rsplit_once('-').is_some_and(|(code, suffix)| {
        code.split(['-', '_']).all(|part| !part.is_empty() && part.chars().all(char::is_alphanumeric))
            && !suffix.is_empty() && suffix.bytes().all(|byte| byte.is_ascii_digit())
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    const START: u64 = 100_000;

    fn owner() -> PlanOwner {
        PlanOwner {
            account: "fixture".into(), session_generation: 7,
            plugin_id: "fixture-plugin".into(), plugin_version: "0.2.0".into(),
        }
    }

    fn request(ids: &[&str]) -> Request {
        Request { sections: ids.iter().map(|id| (*id).into()).collect(), start_ms: START }
    }

    fn arm(book: &mut PlanBook, owner: &PlanOwner, ids: &[&str]) -> PlanId {
        let prepared = book.prepare(owner.clone(), request(ids), 0).unwrap();
        book.arm(prepared, owner, 0).unwrap()
    }

    fn statuses(book: &PlanBook, owner: &PlanOwner) -> Vec<Status> {
        book.snapshot(owner).rows.into_iter().map(|row| row.status).collect()
    }

    #[test]
    fn attempts_in_confirmed_order_and_stops_on_school_credit_limit() {
        let owner = owner();
        let mut book = PlanBook::default();
        let id = arm(&mut book, &owner, &["A-01", "课-01", "课-02", "B-01", "C-01", "D-01"]);
        assert!(!book.prepare_session(&owner, id, START - PREPARE_BEFORE_MS - 1).unwrap());
        assert!(book.prepare_session(&owner, id, START - PREPARE_BEFORE_MS).unwrap());
        assert_eq!(book.begin_attempt(&owner, id, START - 1), Ok(None));
        assert_eq!(book.begin_attempt(&owner, id, START), Ok(Some("A-01".into())));
        book.complete_attempt(&owner, id, "A-01", AttemptOutcome::Full).unwrap();
        assert_eq!(book.begin_attempt(&owner, id, START), Ok(Some("课-01".into())));
        assert!(book.authorize_dispatch(&owner, id, "课-02", START).is_err());
        book.authorize_dispatch(&owner, id, "课-01", START).unwrap();
        assert!(book.authorize_dispatch(&owner, id, "课-01", START).is_err());
        book.complete_attempt(&owner, id, "课-01", AttemptOutcome::Selected).unwrap();
        assert_eq!(book.begin_attempt(&owner, id, START), Ok(Some("课-02".into())));
        book.complete_attempt(&owner, id, "课-02", AttemptOutcome::SameCourse).unwrap();
        assert_eq!(book.begin_attempt(&owner, id, START), Ok(Some("B-01".into())));
        assert!(book.complete_attempt(&owner, id, "课-01", AttemptOutcome::Selected).is_err());
        book.complete_attempt(&owner, id, "B-01", AttemptOutcome::Conflict).unwrap();
        assert_eq!(book.begin_attempt(&owner, id, START), Ok(Some("C-01".into())));
        assert!(book.complete_attempt(&owner, id, "C-01", AttemptOutcome::CreditLimit(Some(29.0))).is_err());
        book.authorize_dispatch(&owner, id, "C-01", START).unwrap();
        book.complete_attempt(&owner, id, "C-01", AttemptOutcome::CreditLimit(Some(29.0))).unwrap();
        let snapshot = book.snapshot(&owner);
        assert_eq!(snapshot.credit_limit, Some(29.0));
        assert_eq!(snapshot.phase, Phase::Stopped);
        assert_eq!(snapshot.message, Some("已超过学校学分上限。"));
        assert_eq!(statuses(&book, &owner), [Status::Full, Status::Selected, Status::SameCourse,
            Status::Conflict, Status::CreditLimit, Status::NotAttempted]);
        assert!(!book.is_active(&owner.plugin_id));
        assert!(book.begin_attempt(&owner, id, START).is_err());
    }

    #[test]
    fn invalidates_pending_confirmation_and_rejects_stale_owners() {
        let owner = owner();
        let other = PlanOwner { session_generation: 8, ..owner.clone() };
        let mut book = PlanBook::default();
        assert!(book.prepare(owner.clone(), request(&["A-01", "A-01"]), 0).is_err());
        assert!(book.prepare(owner.clone(), request(&["A--01"]), 0).is_err());
        let prepared = book.prepare(owner.clone(), request(&["A-01"]), 0).unwrap();
        assert!(book.arm(prepared, &other, 0).is_err());
        let prepared = book.prepare(owner.clone(), request(&["A-01"]), 0).unwrap();
        assert!(book.cancel_all().is_none());
        assert!(book.arm(prepared, &owner, 0).is_err());
        let id = arm(&mut book, &owner, &["A-01"]);
        assert!(book.prepare_session(&other, id, START).is_err());
        assert!(book.snapshot(&other).rows.is_empty());
        assert!(book.cancel(&other, id).is_err());
        book.cancel(&owner, id).unwrap();
        let new_id = arm(&mut book, &owner, &["B-01"]);
        assert_ne!(id, new_id);
        assert!(book.cancel(&owner, id).is_err());
    }

    #[test]
    fn plugin_updates_block_new_plans_and_invalidate_open_confirmations() {
        let owner = owner();
        let mut book = PlanBook::default();
        let prepared = book.prepare(owner.clone(), request(&["A-01"]), 0).unwrap();
        assert!(book.reserve_plugin_mutation(&owner.plugin_id, false).unwrap().is_none());
        assert!(book.prepare(owner.clone(), request(&["B-01"]), 0).is_err());
        assert!(book.arm(prepared, &owner, 0).is_err());
        book.release_plugin_mutation(&owner.plugin_id);
        assert!(book.prepare(owner.clone(), request(&["B-01"]), 0).is_ok());
    }

    #[test]
    fn disabling_plugin_cancels_its_active_plan() {
        let owner = owner();
        let mut book = PlanBook::default();
        arm(&mut book, &owner, &["A-01", "B-01"]);
        assert_eq!(book.reserve_plugin_mutation(&owner.plugin_id, false).err(), Some("plugin-plan-active: 请先取消选课计划，再更改此插件。"));
        let cancelled = book.reserve_plugin_mutation(&owner.plugin_id, true).unwrap().unwrap();
        assert_eq!(cancelled.0, owner);
        assert_eq!(cancelled.1.phase, Phase::Cancelled);
        assert!(cancelled.1.message.unwrap().contains("已发出的请求不会撤回"));
        assert!(cancelled.1.rows.iter().all(|row| row.status == Status::NotAttempted));
        assert!(!book.is_active(&owner.plugin_id));
    }

    #[test]
    fn distinguishes_unconfirmed_dispatch_and_deadline_before_dispatch() {
        let owner = owner();
        let mut book = PlanBook::default();
        let id = arm(&mut book, &owner, &["A-01", "B-01"]);
        book.prepare_session(&owner, id, START).unwrap();
        book.begin_attempt(&owner, id, START).unwrap();
        assert!(book.authorize_dispatch(&owner, id, "A-01", START + RUN_LIMIT_MS).is_err());
        assert_eq!(statuses(&book, &owner), [Status::NotAttempted, Status::NotAttempted]);
        let stopped = book.stop(&owner, id, StopReason::TransportFailed).unwrap();
        assert_eq!(stopped.phase, Phase::Stopped);
        assert_eq!(stopped.message, Some(StopReason::Deadline.message()));
        let id = arm(&mut book, &owner, &["A-01", "B-01"]);
        book.prepare_session(&owner, id, START).unwrap();
        book.begin_attempt(&owner, id, START).unwrap();
        book.authorize_dispatch(&owner, id, "A-01", START).unwrap();
        book.complete_attempt(&owner, id, "A-01", AttemptOutcome::Unconfirmed).unwrap();
        assert_eq!(statuses(&book, &owner), [Status::Unconfirmed, Status::NotAttempted]);
        assert_eq!(book.snapshot(&owner).phase, Phase::Stopped);
        assert_eq!(book.snapshot(&owner).message, Some("结果待核对，已停止后续提交。"));
    }

    #[test]
    fn account_change_revokes_a_dispatch_and_keeps_results_for_the_original_owner() {
        let owner = owner();
        let new_owner = PlanOwner { account: "other".into(), session_generation: owner.session_generation + 1, ..owner.clone() };
        let mut book = PlanBook::default();
        let id = arm(&mut book, &owner, &["A-01", "B-01"]);
        book.prepare_session(&owner, id, START).unwrap();
        book.begin_attempt(&owner, id, START).unwrap();
        assert!(book.authorize_dispatch(&new_owner, id, "A-01", START).is_err());
        book.authorize_dispatch(&owner, id, "A-01", START).unwrap();

        let (cancelled_owner, cancelled) = book.cancel_all().unwrap();
        assert_eq!(cancelled_owner, owner);
        assert_eq!(cancelled.phase, Phase::Cancelled);
        assert_eq!(statuses(&book, &owner), [Status::Unconfirmed, Status::NotAttempted]);
        assert_eq!(book.snapshot(&new_owner).phase, Phase::Idle);
        assert!(book.complete_attempt(&owner, id, "A-01", AttemptOutcome::Selected).is_err());
        assert!(book.authorize_dispatch(&owner, id, "B-01", START).is_err());
        assert!(book.stop(&owner, id, StopReason::TransportFailed).is_none());
    }
}
