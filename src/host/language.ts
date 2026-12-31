// The language of the program outside: that of the system, unless the variable says otherwise. Imported before anything
// with text in it (see src/brain/language.ts).
const system = () => (Intl.DateTimeFormat().resolvedOptions().locale.startsWith('zh') ? 'zh' : 'en');

process.env.TEAM_HARNESS_LANGUAGE ??= system();
