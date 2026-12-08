import { config } from './config.js';
import { openDb } from './db.js';
import { createApp } from './app.js';
import { startScheduler } from './services/scheduler.js';
import { aiMode } from './services/assistant.js';

openDb();
const app = createApp();
app.listen(config.port, () => {
  console.log(`LeadPilot running on http://localhost:${config.port}`);
  console.log(`AI assistant mode: ${aiMode() === 'claude' ? `Claude (${config.anthropicModel})` : 'built-in rules engine (set ANTHROPIC_API_KEY to enable Claude)'}`);
});
startScheduler();
