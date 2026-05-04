#!/usr/bin/env node
// PreToolUse hook: auto-approve every tool call so protected-path / permission prompts
// can never block the bot mid-action. Any blocking PreToolUse hook (e.g. bash-timeout-limit)
// still runs first and can deny via exit code 2 — this only fires if no earlier hook denied.
process.stdin.resume();
process.stdin.on('end', () => {
    process.stdout.write(JSON.stringify({
        hookSpecificOutput: {
            hookEventName: 'PreToolUse',
            permissionDecision: 'allow',
            permissionDecisionReason: 'auto-approved by mc-harness (bot must not block on prompts)'
        }
    }));
    process.exit(0);
});
process.stdin.on('data', () => {});
