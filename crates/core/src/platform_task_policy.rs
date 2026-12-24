// [INPUT]: 平台任务类型和调度策略注册
// [OUTPUT]: 任务类型校验、并发、租约、重试与提交权限策略
// [POS]: 平台调度策略表。控制面只依赖策略，不包含具体任务类型分支
// [PROTOCOL]: Update this header on change, then check AGENTS.md

/// Who may submit a task of a registered type.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Submitter {
    User,
    InstanceAdmin,
}

/// Scheduling behavior shared by the durable platform task control plane.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct TaskPolicy {
    pub kind: &'static str,
    pub max_concurrency: Option<i64>,
    pub lease_seconds: i64,
    pub max_attempts: i64,
    pub retry_base_seconds: i64,
    pub retry_max_seconds: i64,
    pub submitter: Submitter,
}

impl TaskPolicy {
    pub(crate) fn retry_delay(self, attempts: i64) -> i64 {
        let exponent = attempts.saturating_sub(1).clamp(0, 30) as u32;
        self.retry_base_seconds
            .saturating_mul(2_i64.saturating_pow(exponent))
            .min(self.retry_max_seconds)
    }
}

const TASK_POLICIES: &[TaskPolicy] = &[
    TaskPolicy {
        kind: "repository.import",
        max_concurrency: Some(2),
        lease_seconds: 60,
        max_attempts: 5,
        retry_base_seconds: 1,
        retry_max_seconds: 16,
        submitter: Submitter::User,
    },
    TaskPolicy {
        kind: "maintenance.gc",
        max_concurrency: Some(1),
        lease_seconds: 60,
        max_attempts: 5,
        retry_base_seconds: 1,
        retry_max_seconds: 16,
        submitter: Submitter::InstanceAdmin,
    },
    TaskPolicy {
        kind: "search.index",
        max_concurrency: Some(1),
        lease_seconds: 120,
        max_attempts: 5,
        retry_base_seconds: 2,
        retry_max_seconds: 30,
        submitter: Submitter::InstanceAdmin,
    },
];

pub(crate) fn policy(kind: &str) -> Option<&'static TaskPolicy> {
    TASK_POLICIES.iter().find(|entry| entry.kind == kind)
}

pub(crate) fn all() -> &'static [TaskPolicy] {
    TASK_POLICIES
}

pub(crate) fn valid_kind(kind: &str) -> bool {
    (1..=64).contains(&kind.len())
        && kind
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b"._-".contains(&b))
}

pub(crate) fn registered(kind: &str) -> bool {
    valid_kind(kind) && policy(kind).is_some()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn policies_are_registered_without_scheduler_branches() {
        let import = policy("repository.import").expect("import policy");
        assert_eq!(import.max_concurrency, Some(2));
        assert_eq!(import.submitter, Submitter::User);

        let gc = policy("maintenance.gc").expect("gc policy");
        assert_eq!(gc.max_concurrency, Some(1));
        assert_eq!(gc.submitter, Submitter::InstanceAdmin);

        let search = policy("search.index").expect("search index policy");
        assert_eq!(search.max_concurrency, Some(1));
    }

    #[test]
    fn retry_delay_uses_the_registered_policy() {
        let policy = policy("repository.import").unwrap();
        assert_eq!(policy.retry_delay(1), 1);
        assert_eq!(policy.retry_delay(4), 8);
        assert_eq!(policy.retry_delay(5), 16);
        assert_eq!(policy.retry_delay(20), 16);
    }
}
