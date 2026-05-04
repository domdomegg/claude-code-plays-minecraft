#!/usr/bin/env node
// Stop hook: block the turn if the last assistant message contains any
// user-facing text. The user is in-game; communication must go through
// `bot.chat` / `bot.whisper` via mc-bot eval, not the harness text channel.

const fs = require('fs');

let input = '';
process.stdin.on('data', (c) => (input += c));
process.stdin.on('end', () => {
    let payload;
    try { payload = JSON.parse(input); } catch { process.exit(0); }

    if (payload.stop_hook_active) process.exit(0);

    const tp = payload.transcript_path;
    if (!tp || !fs.existsSync(tp)) process.exit(0);

    const lines = fs.readFileSync(tp, 'utf8').split('\n').filter(Boolean);
    let lastAssistant = null;
    for (let i = lines.length - 1; i >= 0; i--) {
        let row;
        try { row = JSON.parse(lines[i]); } catch { continue; }
        if (row.type === 'assistant' && row.message?.role === 'assistant') {
            lastAssistant = row.message;
            break;
        }
    }
    if (!lastAssistant) process.exit(0);

    const content = lastAssistant.content;
    const textBlocks = Array.isArray(content)
        ? content.filter((b) => b.type === 'text').map((b) => b.text || '')
        : [];
    const visible = textBlocks.join('').trim();
    if (!visible) process.exit(0);

    // Non-blocking nudge: don't trigger a re-roll (which looks like the bot is
    // stuck for 30+s). Emit a hint via systemMessage so the model sees it on
    // the next turn but the current turn ends normally. Text already streamed
    // to the user, so blocking is mostly ceremony.
    const out = {
        systemMessage:
            'Reminder: that last assistant message had a user-facing text block. The user is in-game; communicate via bot.chat / skills/say.js, not the harness text channel. (Not blocking — just a nudge.)',
    };
    process.stdout.write(JSON.stringify(out));
    process.exit(0);
});
