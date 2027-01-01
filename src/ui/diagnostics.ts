import manifest from '../../package.json' with {type: 'json'};

// The protocol below is local, not a redactor for arbitrary text. Add a literal
// here when adding a reportable operation/stage. Never log query arguments.
const words = (s: string) => new Map(s.trim().split(/\s+/).map(key => [key, key]));
const operations = words(`
  auth_status login verify logout
  get_term_info get_class_table get_class_table_extra get_exam_schedule get_lab_schedule
  grades get_grade grade_detail exams rank credential_rank empty_classrooms
  gym_grade gym_grade_compatible gym_appointments gym_appointments_compatible calendar_source fitness_standards
  lab_schedule lab_semesters lab_courses lab_grades lab_virtual_grades
  card_balance card_history electricity electricity_compatible email_portal_unread
  net_http_status net_http_enable net_http_disable net_portal_usage net_usage net_orders net_month_detail net_day_detail net_overdue net_lock
  eval_authorize_stage eval_stage_course eval_submit_task
  plugin_runtime_file plugin_runtime_view plugin_runtime_worker`);
const codes = words('auth-expired not-logged-in service-expired network upstream-unavailable invalid-args restricted no-record unknown-op consent-required gym-http-required');
const stages = words(`gym-sso gym-login gym-score gym-appointments hdjw-login hdjw-read summary-login summary-network summary-mail card-record-login card-record-account
  card-record-page card-iportal-login card-iportal-balance portal-login card-balance card-history
  dorm-login dorm-record dorm-power dorm-power-http net-sso net-validate net-login net-usage net-orders
  net-month net-day net-overdue net-lock`);
const causes = words('timeout connect network redirect html format protocol policy rejected');
for (let n = 400; n <= 599; n++) causes.set(`http-${n}`, `http-${n}`);
const dormCauses = words('request body decode');
const netReadStages = words('net-usage net-orders net-month net-day net-overdue net-lock');
function specificCause(stage: string, cause: string): string | undefined {
  if (stage==='gym-score' && (cause==='exempt' || cause==='incomplete-profile')) return cause;
  if ((stage==='hdjw-login' || stage==='hdjw-read') && cause==='access-gateway') return 'access-gateway';
  if ((stage==='net-sso' || stage==='net-validate') && cause==='interactive') return 'interactive';
  if (netReadStages.has(stage)) {
    if (cause==='flow-expired') return 'flow-expired';
    if (cause==='too-large') return 'too-large';
  }
  if (stage==='net-orders' && cause==='pagination') return 'pagination';
  if (stage==='dorm-power-http' && cause==='too-large') return 'too-large';
  if (stage==='dorm-power') return dormCauses.get(cause);
}

type Issue = Readonly<{code: string; stage: string}>;
const unknown: Issue = {code: 'unknown', stage: '-'};
const evalStageReasons = new Set(['permission','batch','payload','payload-dto','payload-empty','payload-detail','payload-rules','payload-answer','payload-fields','payload-validation','payload-encoding','rules-mode','rules-average','rules-dimensions','rules-flag','rules-weighted','rules-choice-score','rules-weight','rules-points','rules-saved-answer','confirmation','cancelled','auth','gateway','timeout','network','html','body-too-large','response-format']);
const evalSubmitReasons = new Set(['permission','batch','confirmation','cancelled','auth','gateway','timeout','network','html','body-too-large','response-format','scope','rules','not-staged','readback','staging-record','course-not-pending','answers-incomplete','saved-answers-mismatch','saved-score-mismatch','saved-result-id','saved-answer-shape']);
function evalReason(value: string, reasons: Set<string>): string | undefined {
  if (reasons.has(value)) return value;
  const match = /^http-(\d{3})$/.exec(value);
  if (!match || match[0] !== value) return;
  const status = Number(match[1]);
  return status >= 300 && status <= 599 ? value : undefined;
}
function evaluationIssue(value: unknown, stage: 'eval-stage' | 'eval-submit', reasons: Set<string>): Issue | undefined {
  if (typeof value !== 'string' || value.length > 512) return;
  // Cancellation is fixed even when the native message has an arbitrary suffix.
  // Do not inspect or copy that suffix into the report.
  if (value.startsWith('evaluation-confirm-cancelled:')) return {code: 'cancelled', stage};
  const before = new RegExp(`^${stage}:([^:]+)$`).exec(value);
  if (before && before[0] === value) {
    const code = evalReason(before[1], reasons);
    return code ? {code, stage} : undefined;
  }
  const after = new RegExp(`^evaluation-write-result-unknown: ${stage}:([^:]+)$`).exec(value);
  if (after && after[0] === value) {
    const code = evalReason(after[1], reasons);
    return code ? {code, stage: `${stage}-uncertain`} : undefined;
  }
  return;
}
function wireIssue(value: unknown, evaluationStage?: 'eval-stage' | 'eval-submit'): Issue | undefined {
  if (typeof value !== 'string' || value.length > 512) return;
  const evaluation = evaluationStage
    ? evaluationIssue(value, evaluationStage, evaluationStage === 'eval-submit' ? evalSubmitReasons : evalStageReasons)
    : undefined;
  if (evaluation) return evaluation;
  if (value.startsWith('life:')) {
    const parts = value.split(':', 4);
    if (parts.length !== 3) return;
    const stage = stages.get(parts[1]);
    const code = stage ? causes.get(parts[2]) ?? specificCause(stage, parts[2]) : undefined;
    return stage && code ? {stage, code} : undefined;
  }
  // Native generic errors are either a code or `code: explanation`. Only
  // the dictionary value survives; never search for tokens in the explanation.
  const delim = value.indexOf(': ');
  const token = delim < 0 ? value : value.slice(0, delim);
  const code = codes.get(token) ?? (value === 'not logged in' ? 'not-logged-in' : undefined);
  return code ? {code, stage: '-'} : undefined;
}
function classify(error: unknown, evaluationStage?: 'eval-stage' | 'eval-submit'): Issue {
  if (typeof error === 'string') return wireIssue(error, evaluationStage) ?? unknown;
  if (!error || typeof error !== 'object') return unknown;
  // No stringification, getters, inherited properties, stacks or nested data.
  // Even an exception thrown by a proxy must not change the business error.
  try {
    for (const key of ['code', 'message']) {
      const issue = wireIssue(Object.getOwnPropertyDescriptor(error, key)?.value, evaluationStage);
      if (issue) return issue;
    }
  } catch { /* unrecognised error envelope */ }
  return unknown;
}

const capacity = 150;
const heading = `微湖大 · 脱敏诊断日志\n客户端版本：${manifest.version}\nUTC时间\t操作\t耗时(ms)\t结果\t错误代码\t阶段\n`;
type Entry = Issue & {utc: string; op: string; ms: number; status: '成功' | '失败'};
function line(e: Entry) { return [e.utc, e.op, e.ms, e.status, e.code, e.stage].join('\t'); }

class Diagnostics {
  private entries: Entry[] = [];
  private epoch = 0;
  private enabled = true;
  private groupStart = 0;
  private readonly subscribers = new Set<() => void>();
  private snapshot: Readonly<{enabled: boolean; count: number; text: string}> =
    Object.freeze({enabled: true, count: 0, text: heading});
  readonly getSnapshot = () => this.snapshot;
  readonly subscribe = (notify: () => void) => {
    this.subscribers.add(notify);
    return () => { this.subscribers.delete(notify); };
  };
  private publish() {
    this.snapshot = Object.freeze({enabled: this.enabled, count: this.entries.length,
      text: heading + this.entries.map(line).join('\n')});
    for (const notify of this.subscribers) {
      try { notify(); } catch { /* a view must not change the wrapped call's outcome */ }
    }
  }
  clear() {
    this.epoch++;
    this.entries = [];
    this.groupStart = 0;
    this.publish();
  }
  setEnabled(enabled: boolean) {
    if (this.enabled === enabled) return;
    this.enabled = enabled;
    // Opt-out also forgets the current buffer. Opt-in starts a fresh epoch.
    this.clear();
  }
  // IPC can succeed but its shape may fail UI validation. Record only this static
  // category and a known operation, never the malformed payload or exception.
  resultFormat(op:string){const safe=operations.get(op);if(this.enabled && safe)this.record(this.epoch,performance.now(),safe,'失败',{stage:'display',code:'format'});}
  private record(epoch: number, start: number, op: string, status: Entry['status'], issue: Issue) {
    if (epoch !== this.epoch || !this.enabled) return;
    const now = performance.now();
    const entry: Entry = {utc: new Date().toISOString(), op, ms: Math.max(0, Math.round(now - start)), status, ...issue};
    const last = this.entries.at(-1);
    // Only collapse adjacent identical signatures in a fixed 1 s window.
    // Keep the latest observation, not an unbounded history of repeat times.
    if (last && now - this.groupStart < 1000 && last.op === op && last.status === status &&
        last.code === issue.code && last.stage === issue.stage) {
      this.entries[this.entries.length - 1] = entry;
    } else {
      if (this.entries.length === capacity) this.entries.shift();
      this.entries.push(entry);
      this.groupStart = now;
    }
    this.publish();
  }
  // Wrap the complete operation, including the caller's existing expiry checks.
  // The result is opaque, and the original value or thrown object is preserved.
  async run<T>(op: string, fn: () => T | PromiseLike<T>): Promise<T> {
    const safeOp = operations.get(op);
    if (!this.enabled || safeOp === undefined) return fn();
    const epoch = this.epoch, start = performance.now();
    let value: T;
    try { value = await fn(); }
    catch (error) {
      if (this.epoch === epoch) this.record(epoch, start, safeOp, '失败', classify(error, safeOp === 'eval_authorize_stage' || safeOp === 'eval_stage_course' ? 'eval-stage' : safeOp === 'eval_submit_task' ? 'eval-submit' : undefined));
      throw error;
    }
    this.record(epoch, start, safeOp, '成功', {code: '-', stage: '-'});
    return value;
  }
}

export const diagnostics = new Diagnostics();
