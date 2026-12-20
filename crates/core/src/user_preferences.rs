// [INPUT]: 已认证的完整个人身份与受支持的语言偏好
// [OUTPUT]: 仅本人可读写的 auto、简体中文或英语选择
// [POS]: 私人账号偏好边界，不复用公开 Profile 或按仓库偏好
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use crate::store::*;

fn supported(language: &str) -> bool {
    matches!(language, "auto" | "zh-CN" | "en")
}

pub(crate) fn get_user_preferences(c: &Ctx, _: Empty) -> R<UserPreferences> {
    c.unrestricted()?;
    let language =
        c.db.query_row(
            "SELECT language FROM user_preferences WHERE login=?",
            [&c.user],
            |row| row.get::<_, String>(0),
        )
        .optional()?
        .unwrap_or_else(|| "auto".into());
    ensure!(
        supported(&language),
        Status::data_loss("invalid stored language preference")
    );
    Ok(UserPreferences { language })
}

pub(crate) fn update_user_preferences(c: &Ctx, input: UserPreferences) -> R<UserPreferences> {
    c.unrestricted()?;
    ensure!(supported(&input.language), bad("language preference"));
    c.db.execute(
        "INSERT INTO user_preferences(login,language) VALUES(?,?) ON CONFLICT(login) DO UPDATE SET language=excluded.language",
        params![c.user, input.language],
    )?;
    Ok(input)
}
