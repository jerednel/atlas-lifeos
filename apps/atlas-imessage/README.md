# Atlas text bridge

Lets you talk to Atlas from your phone, and lets Atlas talk to you. A long-running process (its own LaunchAgent, `make imessage-start`) polls for your messages, asks Atlas (through the console when it's open, otherwise a headless `claude -p` run in lifeos), and texts the answer back. Scheduled jobs and the `speaker` job send through its outbox. Config and state live outside git in `~/.local/state/lifeos/imessage/`.

Two transports, chosen by `config.json`:

- **Telegram (recommended)**: Atlas has its own bot identity, so no second Apple ID is needed. In Telegram, message **@BotFather**, send `/newbot`, and copy the token. Save `{"token": "<token>", "chatId": null, "pairCode": "123456"}` (any 6 digits) to `~/.local/state/lifeos/imessage/telegram.json` (`chmod 600`; never commit it), put `{"transport": "telegram"}` in `config.json`, run `make imessage-start`, then send `/pair 123456` to your bot. Only the paired chat is ever answered. Bot chats are not end-to-end encrypted. If your company inspects TLS, the LaunchAgent sets `NODE_USE_SYSTEM_CA=1` so Node trusts the system certificates.
- **iMessage**: needs a second Apple ID signed in to Messages on this Mac and Full Disk Access for the `node` binary. `config.json` holds `accountLogin`, `handles` and `sendTo`.

What you can do by text: chat with Atlas (same thread as the console, flagged by channel), start a coding agent on a board task or an existing worktree (PR number or branch), steer it, and get a report at the end of each agent turn. Replies follow `voice-rules.txt`: plain text, short, first names only, no client or system names or figures. Text turns use the strict deny list in `jobs/denied-tools.common` (no pushes, no Jira or Confluence writes, no helpers).
