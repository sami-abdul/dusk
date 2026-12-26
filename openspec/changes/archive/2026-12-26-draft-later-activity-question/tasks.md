## 1. Server

- [x] 1.1 One check by ID that refuses on facts, asks about later activity and sends otherwise
- [x] 1.2 A record of the server's own messages, used in place of wording
- [x] 1.3 Rolled-back and cancelled rows never count, also when linked only through a turn item
- [x] 1.4 The answer by ID on the Comms confirm, the Comms revision and the Inbox reply
- [x] 1.5 Remove the wording rules, the stop words and paging from the check

## 2. Screen

- [x] 2.1 An inline notice in Comms and the Inbox: I sent this one or Go back for a confirm, Ask for the change anyway or Go back for a revision
- [x] 2.2 Focus on Go back; Escape closes; works on a phone

## 3. Tests

- [x] 3.1 The five blocked cases on real-shaped IDs
- [x] 3.2 Cases A to D never send without a question or a refusal
- [x] 3.3 The answer goes through on the first try, and asks again when something newer arrived

## 4. Third review

- [x] 4.1 Match the contact in code, not with SQLite's lower(); ask when a full list has no match
- [x] 4.2 Ask, and keep the text, when a retried Inbox revision gets the question
- [x] 4.3 A Comms revision answered anyway sends the text in the box and keeps its retry flags
- [x] 4.4 A queued reply uses an answer for one attempt only

## 5. Fourth review

- [x] 5.1 Text that Go back put back survives one change of ask, on the queued reply and the retried reply
- [x] 5.2 Go back on a retried interrupted reply keeps the reply and its request ID
- [x] 5.3 An emptied Comms revision box sends nothing unless the question came from Retry revision
- [x] 5.4 Keep the Go back mark on the stored unconfirmed reply, so a card switch or a reload does not lose it
