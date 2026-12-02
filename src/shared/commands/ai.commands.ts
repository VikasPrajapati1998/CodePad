// AI menu: Bob (chat) at the top, then the sub-menus Suggestions, Writing, Summaries, Learning and Models (a flat list of
// 20 items was taller than the screen allows and made the native menu open upwards). Loaded by the main process
// (menuBuilder.ts) only; the matching run() handlers are registered by renderer/features/{ai-suggest,autosuggest,
// ai-summary,ai-model,ai-learning,grammar-online,versions}.ts.
const commands: CommandEntry[] = [
  { id: 'ai.chat', title: 'Chat with Bob...', menu: 'AI', order: 10, when: 'any' },
  { id: 'ai.chatExport', title: 'Download Chat with Bob (.docx)...', menu: 'AI', order: 11, when: 'any' },
  { id: 'ai.web.toggle', title: 'Web Search for Bob', menu: 'AI', order: 12, when: 'any', checkedSetting: 'web.enabled' },

  { id: 'ai.toggleSuggestions', title: 'AI Suggestions (Ghost Text)', menu: 'AI/Suggestions', order: 20, when: 'any', checkedSetting: 'ai.enabled' },
  { id: 'suggest.toggleDropdown', title: 'Word Suggestions While Typing', menu: 'AI/Suggestions', order: 21, when: 'any', checkedSetting: 'editor.autoSuggest' },
  { id: 'ai.suggestNow', title: 'Suggest Now', menu: 'AI/Suggestions', order: 22, when: 'text', large: 'ok' },

  { id: 'ai.checkGrammar', title: 'Check Grammar and Spelling with AI...', menu: 'AI/Writing', order: 30, when: 'text', large: 'ok' },
  { id: 'grammar.checkOnline', title: 'Check Grammar Online (free LanguageTool)...', menu: 'AI/Writing', order: 31, when: 'text', large: 'ok' },
  { id: 'ai.rewrite', title: 'Rewrite / Restructure with AI...', menu: 'AI/Writing', order: 32, when: 'text', large: 'ok' },

  { id: 'ai.summarizeFile', title: 'Summarize Current File', menu: 'AI/Summaries', order: 40, accelerator: 'CmdOrCtrl+Shift+J', when: 'any' },
  { id: 'ai.summarizeSelection', title: 'Summarize Selection', menu: 'AI/Summaries', order: 41, when: 'text', large: 'ok' },
  { id: 'ai.cancelSummary', title: 'Cancel Summary', menu: 'AI/Summaries', order: 42, when: 'any' },
  { id: 'ai.clearSummaryCache', title: 'Clear Summary Cache', menu: 'AI/Summaries', order: 43, separatorBefore: true, when: 'any' },

  { id: 'ai.learning.toggle', title: 'Learn From My Usage', menu: 'AI/Learning', order: 50, when: 'any', checkedSetting: 'ai.learning' },
  { id: 'ai.learning.manage', title: 'Manage Learned Data...', menu: 'AI/Learning', order: 51, when: 'any' },
  { id: 'ai.learning.clear', title: 'Erase Learned Data...', menu: 'AI/Learning', order: 52, when: 'any' },

  { id: 'ai.manageModels', title: 'Manage Models...', menu: 'AI/Models', order: 60, when: 'any' },
  { id: 'ai.downloadModel', title: 'Download AI Model', menu: 'AI/Models', order: 61, separatorBefore: true, when: 'any' },
  { id: 'ai.deleteModel', title: 'Delete AI Model...', menu: 'AI/Models', order: 62, when: 'any' },
  { id: 'ai.showStatus', title: 'AI Model Status...', menu: 'AI/Models', order: 63, when: 'any' },

  // Version history of text tabs (renderer/features/versions.ts); listed under File > File Tools, after Monitor.
  { id: 'versions.save', title: 'Save Version...', menu: 'File/File Tools', order: 58.5, separatorBefore: true, when: 'text', large: 'off' },
  { id: 'versions.show', title: 'Version History...', menu: 'File/File Tools', order: 58.6, when: 'text', large: 'off' },
];

export = commands;
