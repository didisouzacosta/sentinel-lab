---
"workers-sentinel": patch
---

Source maps over 2 MB no longer fail with a 500 on upload (SQLite in Durable Objects refuses any single value over 2 MB). Maps are now stored in 500,000-character pieces, never splitting a surrogate pair, and are replaced, evicted and deleted as a whole; maps saved before this change are still read.
