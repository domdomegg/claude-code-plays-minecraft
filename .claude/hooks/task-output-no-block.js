#!/usr/bin/env node
// PreToolUse hook on TaskOutput: reject blocking waits longer than 5000ms.
// Forces reliance on task notifications so the bot stays reactive to in-game chat
// instead of going deaf while a long Monitor task runs.
let buf = '';
process.stdin.on('data', (c) => (buf += c));
process.stdin.on('end', () => {
    let input;
    try { input = JSON.parse(buf); }
    catch { process.exit(0); }
    const args = input?.tool_input || {};
    const block = args.block;
    const timeout = args.timeout;
    if (block === true && (typeof timeout !== 'number' || timeout > 3000)) {
        process.stderr.write(
            'TaskOutput with block:true is capped at timeout ≤ 3000ms (matches the Bash limit). ' +
            'For longer-running tasks, use block:false and rely on task-notification events ' +
            '(or your mc-bot tail Monitor) to react. Blocking on long Monitors makes the bot deaf to chat.\n'
        );
        process.exit(2);
    }
    process.exit(0);
});
