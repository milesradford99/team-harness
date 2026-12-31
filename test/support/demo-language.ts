// The demo uses this machine's system language and ignores the real configuration. Must be loaded first.
process.env.TEAM_HARNESS_LANGUAGE ??= Intl.DateTimeFormat().resolvedOptions().locale.startsWith('zh') ? 'zh' : 'en';
