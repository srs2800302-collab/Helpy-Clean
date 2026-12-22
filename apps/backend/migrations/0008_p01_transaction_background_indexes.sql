CREATE INDEX p01_event_type_sequence ON domain_events(type,event_sequence);
CREATE INDEX p01_event_actor_role_type ON domain_events(actor_id,actor_role,type,event_sequence);
CREATE INDEX p01_event_type_subject ON domain_events(type,subject_id,event_sequence);
CREATE INDEX p01_event_type_time ON domain_events(type,at);
CREATE INDEX p01_identity_user_position ON user_identities(user_id,position);
CREATE INDEX p01_active_jobs ON jobs(state,job_id) WHERE state IN ('published','reserved','assigned','working','client_accepted');
CREATE INDEX p01_competing_offers ON offers(job_id,chat_id) WHERE state<>'selected';
CREATE INDEX p01_open_offer_chats ON offers(job_id,chat_id) WHERE state='open';
CREATE INDEX p01_open_financial_obligations ON financial_obligations(obligation_id) WHERE settled=0 AND amount<>'0';

-- Status is written by the canonical tagged codec. These predicates are
-- conservative: a nested match can admit a row, never exclude a live status.
CREATE INDEX p01_open_payment_operations ON payment_operations(operation_id)
  WHERE instr(operation_payload,'["status",["string","pending"]]')>0 OR instr(operation_payload,'["status",["string","unknown"]]')>0;
CREATE INDEX p01_open_transfer_attempts ON transfer_attempts(attempt_id)
  WHERE instr(attempt_payload,'["status",["string","pending"]]')>0 OR instr(attempt_payload,'["status",["string","unknown"]]')>0;
CREATE INDEX p01_retention_deadline ON retention_records(deadline,fact_id) WHERE record_kind='current' AND deadline IS NOT NULL;
CREATE INDEX p01_live_delivery ON deliveries(channel,status,delivery_id) WHERE status IN ('requested','pending','failed');
CREATE INDEX p01_non_erased_chat_rows ON chat_messages(chat_id,message_id) WHERE photo_ids_payload<>'{"version":1,"value":["null"]}';
