CREATE TABLE debt_repayments_r60 (
 request_id TEXT PRIMARY KEY, master_id TEXT NOT NULL REFERENCES users(user_id), amount TEXT NOT NULL,
 requested_at INTEGER NOT NULL, agreed_amount TEXT, status TEXT NOT NULL CHECK(status IN('requested','agreed','received','closed')),
 method TEXT CHECK(method IN('cash','bank_transfer','promptpay','wallet','card')), support_chat_id TEXT REFERENCES chat_threads(chat_id), agreement_id TEXT,
 receipt_id TEXT UNIQUE, received_amount TEXT, received_method TEXT CHECK(received_method IN('cash','bank_transfer','promptpay','wallet','card')),
 received_at INTEGER, actor_id TEXT, evidence TEXT,
 CHECK(amount='0' OR (amount NOT GLOB '*[^0-9]*' AND amount GLOB '[1-9]*')),
 CHECK(agreed_amount IS NULL OR agreed_amount='0' OR (agreed_amount NOT GLOB '*[^0-9]*' AND agreed_amount GLOB '[1-9]*')),
 CHECK(received_amount IS NULL OR received_amount='0' OR (received_amount NOT GLOB '*[^0-9]*' AND received_amount GLOB '[1-9]*')),
 CHECK((receipt_id IS NULL AND received_amount IS NULL AND received_method IS NULL AND received_at IS NULL AND actor_id IS NULL AND evidence IS NULL) OR
  (receipt_id IS NOT NULL AND received_amount IS NOT NULL AND received_method IS NOT NULL AND received_at IS NOT NULL AND actor_id IS NOT NULL AND evidence IS NOT NULL AND status='received'))
) STRICT;
INSERT INTO debt_repayments_r60 SELECT * FROM debt_repayments;
DROP TABLE debt_repayments;
ALTER TABLE debt_repayments_r60 RENAME TO debt_repayments;
