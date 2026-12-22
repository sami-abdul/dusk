## 1. Origins and binding

- [x] 1.1 Failing tests: dev origins refused without the opt-in, under any NODE_ENV, on reads, writes and the event stream
- [x] 1.2 Allow the dev origins only with COMMAND_INBOX_DEV_ORIGINS=1, set by the server dev script
- [x] 1.3 Failing test, then refuse a non-loopback bind without an access token

## 2. Mac service script

- [x] 2.1 Failing tests: a label loaded from another plist is never booted out, and a failed bootout is reported
- [x] 2.2 Check the loaded plist path from launchctl print before any bootout, and fail honestly on uninstall
