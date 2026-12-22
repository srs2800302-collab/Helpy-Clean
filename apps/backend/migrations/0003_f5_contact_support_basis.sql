PRAGMA defer_foreign_keys=ON;
-- Preserve every reference explicitly while replacing the parent constraint.
-- DROP/recreate of a referenced parent alone leaves SQLite FK debt at commit.
CREATE TABLE f5_saved_chat_messages AS SELECT * FROM chat_messages;
CREATE TABLE f5_saved_chat_offers AS SELECT * FROM offers;
CREATE TABLE f5_saved_job_chats AS SELECT job_id,selected_chat_id FROM jobs WHERE selected_chat_id IS NOT NULL;
CREATE TABLE f5_saved_repayment_chats AS SELECT request_id,support_chat_id FROM debt_repayments WHERE support_chat_id IS NOT NULL;
CREATE TABLE f5_saved_contact_chats AS SELECT request_id,chat_id FROM support_requests WHERE chat_id IS NOT NULL;
UPDATE jobs SET selected_chat_id=NULL WHERE selected_chat_id IS NOT NULL;
UPDATE debt_repayments SET support_chat_id=NULL WHERE support_chat_id IS NOT NULL;
UPDATE support_requests SET chat_id=NULL WHERE chat_id IS NOT NULL;
DELETE FROM chat_messages;
DELETE FROM offers;
CREATE TABLE chat_threads_f5 (
 chat_id TEXT PRIMARY KEY, context_type TEXT NOT NULL CHECK(context_type IN('job','support')),
 mode TEXT NOT NULL CHECK(mode IN('temporary','working','support','closed')), created_at INTEGER NOT NULL,
 job_id TEXT REFERENCES jobs(job_id), client_id TEXT REFERENCES users(user_id), master_id TEXT REFERENCES users(user_id),
 user_id TEXT REFERENCES users(user_id), user_role TEXT CHECK(user_role IN('client','master')),
 basis TEXT CHECK(basis IN('repayment','resolution','contact')), basis_id TEXT,
 client_spoke INTEGER NOT NULL CHECK(client_spoke IN(0,1)), master_spoke INTEGER NOT NULL CHECK(master_spoke IN(0,1)),
 protected INTEGER NOT NULL CHECK(protected IN(0,1)), waiting_for TEXT, reminder_payload TEXT NOT NULL, language_payload TEXT NOT NULL,
 CHECK((context_type='job' AND job_id IS NOT NULL AND client_id IS NOT NULL AND master_id IS NOT NULL AND client_id<>master_id
   AND user_id IS NULL AND user_role IS NULL AND basis IS NULL AND basis_id IS NULL AND mode<>'support') OR
  (context_type='support' AND job_id IS NULL AND client_id IS NULL AND master_id IS NULL AND user_id IS NOT NULL
   AND user_role IS NOT NULL AND basis IS NOT NULL AND basis_id IS NOT NULL AND mode IN('support','closed')))
) STRICT;
INSERT INTO chat_threads_f5 SELECT * FROM chat_threads;
DROP TABLE chat_threads;
ALTER TABLE chat_threads_f5 RENAME TO chat_threads;
INSERT INTO offers SELECT * FROM f5_saved_chat_offers;
INSERT INTO chat_messages SELECT * FROM f5_saved_chat_messages;
UPDATE jobs SET selected_chat_id=(SELECT selected_chat_id FROM f5_saved_job_chats WHERE f5_saved_job_chats.job_id=jobs.job_id) WHERE job_id IN(SELECT job_id FROM f5_saved_job_chats);
UPDATE debt_repayments SET support_chat_id=(SELECT support_chat_id FROM f5_saved_repayment_chats WHERE f5_saved_repayment_chats.request_id=debt_repayments.request_id) WHERE request_id IN(SELECT request_id FROM f5_saved_repayment_chats);
UPDATE support_requests SET chat_id=(SELECT chat_id FROM f5_saved_contact_chats WHERE f5_saved_contact_chats.request_id=support_requests.request_id) WHERE request_id IN(SELECT request_id FROM f5_saved_contact_chats);
DROP TABLE f5_saved_chat_messages;
DROP TABLE f5_saved_chat_offers;
DROP TABLE f5_saved_job_chats;
DROP TABLE f5_saved_repayment_chats;
DROP TABLE f5_saved_contact_chats;
