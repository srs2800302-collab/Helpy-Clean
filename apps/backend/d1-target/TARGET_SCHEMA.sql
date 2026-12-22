CREATE TABLE repository_meta (
 id TEXT PRIMARY KEY CHECK(id='core'), revision INTEGER NOT NULL CHECK(revision>=0 AND revision<=9007199254740991),
 codec_version INTEGER NOT NULL CHECK(codec_version>0), commit_token TEXT
) STRICT;

CREATE TABLE operation_receipts (
 operation_id TEXT NOT NULL, chunk_index INTEGER NOT NULL CHECK(chunk_index>=0), actor_id TEXT NOT NULL,
 signature TEXT NOT NULL, chunk_count INTEGER NOT NULL CHECK(chunk_count>0), payload_chunk TEXT NOT NULL,
 codec_version INTEGER NOT NULL CHECK(codec_version>0), PRIMARY KEY(operation_id,chunk_index),
 CHECK(chunk_index<chunk_count)
) STRICT;

CREATE TABLE users (
 user_id TEXT PRIMARY KEY, created_at INTEGER NOT NULL, email TEXT UNIQUE, phone TEXT UNIQUE,
 display_name TEXT NOT NULL, photo_id TEXT, locale TEXT NOT NULL,
 client_active INTEGER NOT NULL CHECK(client_active IN(0,1)), master_active INTEGER NOT NULL CHECK(master_active IN(0,1)),
 specialization_payload TEXT NOT NULL, contacts_payload TEXT NOT NULL
) STRICT;

CREATE TABLE user_identities (
 method TEXT NOT NULL, subject TEXT NOT NULL, user_id TEXT NOT NULL REFERENCES users(user_id),
 position INTEGER NOT NULL CHECK(position>=0), PRIMARY KEY(method,subject), UNIQUE(user_id,position)
) STRICT;

CREATE TABLE consumed_claims (claim_id TEXT PRIMARY KEY, purpose TEXT NOT NULL CHECK(purpose IN('login','bind','recover'))) STRICT;

CREATE TABLE catalog_revisions (
 catalog_key TEXT PRIMARY KEY, catalog_id TEXT NOT NULL, version INTEGER NOT NULL CHECK(version>0),
 sequence INTEGER NOT NULL CHECK(sequence>0), status TEXT NOT NULL CHECK(status IN('draft','published')),
 is_current INTEGER NOT NULL CHECK(is_current IN(0,1)), UNIQUE(catalog_id,version), CHECK(is_current=0 OR status='published')
) STRICT;

CREATE TABLE catalog_texts (
 catalog_key TEXT NOT NULL REFERENCES catalog_revisions(catalog_key), text_id TEXT NOT NULL,
 position INTEGER NOT NULL CHECK(position>=0), revision INTEGER NOT NULL CHECK(revision>0),
 meaning INTEGER NOT NULL CHECK(meaning>0), editions_payload TEXT NOT NULL,
 PRIMARY KEY(catalog_key,text_id), UNIQUE(catalog_key,position)
) STRICT;

CREATE TABLE catalog_items (
 catalog_key TEXT NOT NULL REFERENCES catalog_revisions(catalog_key),
 item_type TEXT NOT NULL CHECK(item_type IN('category','entity','scenario','block','binding')), item_id TEXT NOT NULL,
 position INTEGER NOT NULL CHECK(position>=0), payload TEXT NOT NULL,
 PRIMARY KEY(catalog_key,item_type,item_id), UNIQUE(catalog_key,item_type,position)
) STRICT;

CREATE TABLE policies (
 version TEXT PRIMARY KEY, position INTEGER NOT NULL UNIQUE CHECK(position>=0), effective_at INTEGER NOT NULL UNIQUE, policy_payload TEXT NOT NULL
) STRICT;

CREATE TABLE translation_corrections (
 old_catalog_key TEXT NOT NULL, text_id TEXT NOT NULL, new_catalog_key TEXT NOT NULL,
 PRIMARY KEY(old_catalog_key,text_id),
 FOREIGN KEY(old_catalog_key,text_id) REFERENCES catalog_texts(catalog_key,text_id),
 FOREIGN KEY(new_catalog_key,text_id) REFERENCES catalog_texts(catalog_key,text_id)
) STRICT;

CREATE TABLE infrastructure_settings (
 setting_key TEXT PRIMARY KEY, value_payload TEXT NOT NULL, revision INTEGER NOT NULL CHECK(revision>0)
) STRICT;

CREATE TABLE jobs (
 job_id TEXT PRIMARY KEY, client_id TEXT NOT NULL REFERENCES users(user_id),
 state TEXT NOT NULL CHECK(state IN('draft','published','reserved','assigned','working','client_accepted','completed','expired','cancelled')),
 selected_master_id TEXT REFERENCES users(user_id), selected_chat_id TEXT REFERENCES chat_threads(chat_id) DEFERRABLE INITIALLY DEFERRED,
 resolution_id TEXT REFERENCES resolution_cases(case_id) DEFERRABLE INITIALLY DEFERRED, linked_job_id TEXT REFERENCES jobs(job_id),
 accepted_at INTEGER, acceptance_operation_id TEXT, completed_at INTEGER, last_activity_at INTEGER, job_payload TEXT NOT NULL
,
 active_due_at INTEGER CHECK(active_due_at IS NULL OR active_due_at>=0), active_cycle_index INTEGER CHECK(active_cycle_index IS NULL OR active_cycle_index>=0), active_policy_version TEXT, CHECK((active_due_at IS NULL AND active_cycle_index IS NULL AND active_policy_version IS NULL) OR (active_due_at IS NOT NULL AND active_policy_version IS NOT NULL AND ((state='published' AND active_cycle_index IS NOT NULL) OR (state='reserved' AND active_cycle_index IS NULL))))
) STRICT;

CREATE TABLE offers (
 offer_id TEXT PRIMARY KEY, job_id TEXT NOT NULL REFERENCES jobs(job_id), master_id TEXT NOT NULL REFERENCES users(user_id),
 chat_id TEXT NOT NULL UNIQUE REFERENCES chat_threads(chat_id), catalog_key TEXT NOT NULL REFERENCES catalog_revisions(catalog_key),
 initial_price TEXT NOT NULL CHECK(initial_price='0' OR (initial_price NOT GLOB '*[^0-9]*' AND initial_price GLOB '[1-9]*')),
 initial_at INTEGER NOT NULL, state TEXT NOT NULL CHECK(state IN('open','selected','closed')),
 revised_payload TEXT NOT NULL, final_payload TEXT NOT NULL, closed_reason TEXT, UNIQUE(job_id,master_id)
) STRICT;

CREATE TABLE refusal_records (
 refusal_id TEXT PRIMARY KEY, master_id TEXT NOT NULL REFERENCES users(user_id), job_id TEXT NOT NULL REFERENCES jobs(job_id),
 offer_id TEXT REFERENCES offers(offer_id), resolution_decision_id TEXT, at INTEGER NOT NULL, operation_id TEXT NOT NULL UNIQUE
) STRICT;

CREATE TABLE chat_messages (
 message_id TEXT PRIMARY KEY, chat_id TEXT NOT NULL REFERENCES chat_threads(chat_id), position INTEGER NOT NULL CHECK(position>=0),
 author_id TEXT NOT NULL, sender TEXT NOT NULL CHECK(sender IN('user','helpy')), original TEXT NOT NULL, original_language TEXT,
 photo_ids_payload TEXT NOT NULL, at INTEGER NOT NULL, UNIQUE(chat_id,position)
) STRICT;

CREATE TABLE inbox_messages (message_id TEXT PRIMARY KEY, recipient_id TEXT NOT NULL REFERENCES users(user_id), original TEXT NOT NULL, at INTEGER NOT NULL) STRICT;

CREATE TABLE feedback (feedback_id TEXT PRIMARY KEY, author_id TEXT NOT NULL, original TEXT NOT NULL, at INTEGER NOT NULL) STRICT;

CREATE TABLE job_financials (
 job_id TEXT PRIMARY KEY REFERENCES jobs(job_id), funds TEXT NOT NULL CHECK(funds IN('none','held','releasable','allocated')),
 financial_payload TEXT NOT NULL, reservation_payload TEXT NOT NULL

) STRICT;

CREATE TABLE payment_operations (
 operation_id TEXT PRIMARY KEY, job_id TEXT NOT NULL REFERENCES job_financials(job_id), position INTEGER NOT NULL CHECK(position>=0),
 operation_payload TEXT NOT NULL, UNIQUE(job_id,position)
) STRICT;

CREATE TABLE threshold_history (
 master_id TEXT NOT NULL REFERENCES users(user_id), version TEXT NOT NULL UNIQUE, position INTEGER NOT NULL UNIQUE CHECK(position>=0),
 amount TEXT, effective_at INTEGER NOT NULL, PRIMARY KEY(master_id,version),
 CHECK(amount IS NULL OR amount='0' OR (amount NOT GLOB '*[^0-9]*' AND amount GLOB '[1-9]*'))
) STRICT;

CREATE TABLE ledger_entries (
 ledger_id TEXT PRIMARY KEY, master_id TEXT NOT NULL REFERENCES users(user_id), basis TEXT NOT NULL UNIQUE,
 change_amount TEXT NOT NULL, at INTEGER NOT NULL, actor_id TEXT NOT NULL,
 CHECK(change_amount='0' OR (change_amount NOT GLOB '*[^0-9]*' AND change_amount GLOB '[1-9]*') OR
  (substr(change_amount,1,1)='-' AND substr(change_amount,2) NOT GLOB '*[^0-9]*' AND substr(change_amount,2) GLOB '[1-9]*'))
) STRICT;

CREATE TABLE financial_obligations (
 obligation_id TEXT PRIMARY KEY, kind TEXT NOT NULL CHECK(kind IN('payout','refund','compensation')),
 job_id TEXT NOT NULL REFERENCES jobs(job_id), beneficiary_id TEXT NOT NULL REFERENCES users(user_id), decision_id TEXT,
 source_payment_id TEXT REFERENCES payment_operations(operation_id), amount TEXT NOT NULL,
 currency TEXT NOT NULL CHECK(currency='THB'), created_at INTEGER NOT NULL, settled INTEGER NOT NULL CHECK(settled IN(0,1)), type_payload TEXT NOT NULL,
 CHECK(amount='0' OR (amount NOT GLOB '*[^0-9]*' AND amount GLOB '[1-9]*'))
) STRICT;

CREATE TABLE transfer_attempts (
 attempt_id TEXT PRIMARY KEY, obligation_id TEXT NOT NULL REFERENCES financial_obligations(obligation_id),
 position INTEGER NOT NULL CHECK(position>=0), attempt_payload TEXT NOT NULL, UNIQUE(obligation_id,position)
) STRICT;

CREATE TABLE resolution_cases (
 case_id TEXT PRIMARY KEY, job_id TEXT NOT NULL UNIQUE REFERENCES jobs(job_id), request_id TEXT, opened_at INTEGER NOT NULL,
 snapshot_policy TEXT NOT NULL REFERENCES policies(version), evidence_payload TEXT NOT NULL,
 status TEXT NOT NULL CHECK(status IN('admin_resolution_pending','decided','closed_by_master_completion')),
 decision_id TEXT UNIQUE, decision_payload TEXT, CHECK((decision_id IS NULL)=(decision_payload IS NULL))
) STRICT;

CREATE TABLE reviews (
 review_id TEXT PRIMARY KEY, job_id TEXT NOT NULL UNIQUE REFERENCES jobs(job_id), client_id TEXT NOT NULL REFERENCES users(user_id),
 master_id TEXT NOT NULL REFERENCES users(user_id), stars INTEGER NOT NULL CHECK(stars BETWEEN 1 AND 5), marks_payload TEXT NOT NULL,
 comment TEXT NOT NULL, created_at INTEGER NOT NULL, hidden INTEGER NOT NULL CHECK(hidden IN(0,1)), moderation_payload TEXT
) STRICT;

CREATE TABLE hidden_history (
 user_id TEXT NOT NULL REFERENCES users(user_id), role TEXT NOT NULL CHECK(role IN('client','master')), job_id TEXT NOT NULL REFERENCES jobs(job_id),
 PRIMARY KEY(user_id,role,job_id)
) STRICT;

CREATE TABLE domain_events (
 event_id TEXT NOT NULL UNIQUE, event_sequence INTEGER PRIMARY KEY CHECK(event_sequence>=0), operation_id TEXT NOT NULL,
 type TEXT NOT NULL, subject_id TEXT NOT NULL, actor_id TEXT NOT NULL, actor_role TEXT CHECK(actor_role IN('client','master','admin')), at INTEGER NOT NULL,
 recipients_payload TEXT NOT NULL, roles_payload TEXT NOT NULL, facts_payload TEXT NOT NULL, context_payload TEXT NOT NULL,
 proof_payload TEXT NOT NULL, timers_payload TEXT NOT NULL, retentions_payload TEXT NOT NULL, policy_version TEXT REFERENCES policies(version),
 receipt_fact_id TEXT REFERENCES debt_repayments(receipt_id) DEFERRABLE INITIALLY DEFERRED,
 receipt_public_number TEXT,
 CHECK((type='operation:receipt_number' AND receipt_fact_id IS NOT NULL AND receipt_public_number IS NOT NULL AND (substr(receipt_public_number,1,6) GLOB 'HP-[0-9][0-9]-' AND substr(receipt_public_number,7) GLOB '[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]' AND length(CAST(receipt_public_number AS BLOB))=14) AND substr(receipt_public_number,7,8)<>'00000000') OR (type<>'operation:receipt_number' AND receipt_fact_id IS NULL AND receipt_public_number IS NULL))
) STRICT;

CREATE TABLE retention_records (
 fact_id TEXT PRIMARY KEY NOT NULL,
 kind TEXT NOT NULL CHECK(kind IN('communication','evidence','financial','audit','account')), anchor INTEGER,
 anchor_kind TEXT NOT NULL CHECK(anchor_kind IN('completed','recorded')), deadline INTEGER,
 policy_version TEXT NOT NULL REFERENCES policies(version)
) STRICT;

CREATE TABLE support_attachment_sets (
 set_id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(user_id),
 user_role TEXT NOT NULL CHECK(user_role IN('client','master')), created_at INTEGER NOT NULL,
 status TEXT NOT NULL CHECK(status IN('open','submitted','cancelled')),
 request_id TEXT REFERENCES support_requests(request_id)
) STRICT;

CREATE TABLE support_requests (
 request_id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(user_id),
 user_role TEXT NOT NULL CHECK(user_role IN('client','master')), created_at INTEGER NOT NULL,
 status TEXT NOT NULL CHECK(status IN('pending','opened','withdrawn')),
 attachment_set_id TEXT REFERENCES support_attachment_sets(set_id),
 chat_id TEXT REFERENCES chat_threads(chat_id), request_payload TEXT NOT NULL
) STRICT;

CREATE TABLE photo_metadata (
 photo_id TEXT PRIMARY KEY NOT NULL, owner_id TEXT NOT NULL, format TEXT NOT NULL,
 business_ref_kind TEXT NOT NULL CHECK(business_ref_kind IN('profile','job','chat','support_draft')), business_ref_id TEXT NOT NULL,
 present INTEGER CHECK(present IN(0,1)), lifecycle_state TEXT CHECK(lifecycle_state IN('uploading','registered','frozen','erased')),
 lifecycle_operation_id TEXT, lifecycle_signature_digest TEXT, lifecycle_at INTEGER, lifecycle_revision INTEGER, lifecycle_descriptor_present INTEGER CHECK(lifecycle_descriptor_present IN(0,1)), lifecycle_scope_payload TEXT,
 CHECK((lifecycle_state IS NULL AND lifecycle_operation_id IS NULL AND lifecycle_signature_digest IS NULL AND lifecycle_at IS NULL AND lifecycle_revision IS NULL AND lifecycle_descriptor_present IS NULL AND lifecycle_scope_payload IS NULL AND present IS NOT NULL) OR
 (lifecycle_state IS NOT NULL AND lifecycle_operation_id IS NOT NULL AND lifecycle_signature_digest IS NOT NULL AND length(lifecycle_signature_digest)=64 AND lifecycle_at IS NOT NULL AND lifecycle_at>=0 AND lifecycle_revision IS NOT NULL AND lifecycle_revision>0 AND format='image/webp' AND lifecycle_signature_digest NOT GLOB '*[^0-9a-f]*' AND lifecycle_descriptor_present IS NOT NULL AND ((lifecycle_state IN('frozen','erased'))=(lifecycle_scope_payload IS NOT NULL)) AND ((lifecycle_state='uploading' AND present IS NULL) OR (lifecycle_state='registered' AND present IS 1) OR (lifecycle_state IN('frozen','erased') AND present IS 0)))),
 CHECK(lifecycle_scope_payload IS NULL OR json_valid(lifecycle_scope_payload))
) STRICT;

CREATE TABLE "chat_threads" (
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

CREATE TABLE saved_translations (
 translation_id TEXT PRIMARY KEY,
 message_id TEXT REFERENCES chat_messages(message_id) ON DELETE CASCADE,
 request_id TEXT REFERENCES support_requests(request_id) ON DELETE CASCADE,
 target TEXT NOT NULL, provider_version TEXT NOT NULL, source_fingerprint TEXT NOT NULL,
 claim_id TEXT NOT NULL, status TEXT NOT NULL CHECK(status IN('pending','ready','failed')),
 at INTEGER NOT NULL, pending_until INTEGER, translated TEXT, error_code TEXT, source_verified INTEGER NOT NULL DEFAULT 0 CHECK(source_verified IN (0,1)), CHECK(source_verified=0 OR (status='ready' AND message_id IS NOT NULL)),
 CHECK((message_id IS NULL) <> (request_id IS NULL)),
 CHECK((status='pending' AND pending_until IS NOT NULL AND pending_until>at AND translated IS NULL AND error_code IS NULL)
    OR (status='ready' AND pending_until IS NULL AND translated IS NOT NULL AND error_code IS NULL)
    OR (status='failed' AND pending_until IS NULL AND translated IS NULL AND error_code IS NOT NULL AND error_code IN('TranslationUnavailable','TextRejected','TextSafetyUnavailable')))
) STRICT;

CREATE TABLE chat_content_purges (
 chat_id TEXT PRIMARY KEY REFERENCES chat_threads(chat_id), job_id TEXT NOT NULL REFERENCES jobs(job_id),
 selected_chat_id TEXT NOT NULL REFERENCES chat_threads(chat_id), assignment_event_id TEXT NOT NULL REFERENCES domain_events(event_id),
 at INTEGER NOT NULL, message_ids_json TEXT NOT NULL CHECK(json_valid(message_ids_json) AND json_type(message_ids_json)='array'),
 archive_reference TEXT, restrictions_payload TEXT NOT NULL, CHECK(chat_id<>selected_chat_id)
) STRICT;

CREATE TABLE "debt_repayments" (
 request_id TEXT PRIMARY KEY, master_id TEXT NOT NULL REFERENCES users(user_id), amount TEXT NOT NULL,
 requested_at INTEGER NOT NULL, agreed_amount TEXT, status TEXT NOT NULL CHECK(status IN('requested','agreed','received','closed')),
 method TEXT CHECK(method IN('cash','bank_transfer','promptpay','wallet','card')), support_chat_id TEXT REFERENCES chat_threads(chat_id), agreement_id TEXT,
 receipt_id TEXT UNIQUE, received_amount TEXT, received_method TEXT CHECK(received_method IN('cash','bank_transfer','promptpay','wallet','card')),
 received_at INTEGER, actor_id TEXT, evidence TEXT,
 numbering_pending_order INTEGER CHECK(numbering_pending_order IS NULL OR numbering_pending_order>=0),
 CHECK(receipt_id IS NOT NULL OR numbering_pending_order IS NULL),
 CHECK(amount='0' OR (amount NOT GLOB '*[^0-9]*' AND amount GLOB '[1-9]*')),
 CHECK(agreed_amount IS NULL OR agreed_amount='0' OR (agreed_amount NOT GLOB '*[^0-9]*' AND agreed_amount GLOB '[1-9]*')),
 CHECK(received_amount IS NULL OR received_amount='0' OR (received_amount NOT GLOB '*[^0-9]*' AND received_amount GLOB '[1-9]*')),
 CHECK((receipt_id IS NULL AND received_amount IS NULL AND received_method IS NULL AND received_at IS NULL AND actor_id IS NULL AND evidence IS NULL) OR
  (receipt_id IS NOT NULL AND received_amount IS NOT NULL AND received_method IS NOT NULL AND received_at IS NOT NULL AND actor_id IS NOT NULL AND evidence IS NOT NULL AND status='received'))
) STRICT;

CREATE TABLE "deliveries" (
  delivery_id TEXT PRIMARY KEY, event_id TEXT NOT NULL REFERENCES domain_events(event_id), recipient_id TEXT NOT NULL,
  recipient_role TEXT NOT NULL CHECK(recipient_role IN('client','master','admin')), channel TEXT NOT NULL,
  attempt INTEGER NOT NULL CHECK(attempt>0), status TEXT NOT NULL CHECK(status IN('requested','pending','delivered','failed','accepted','unknown')),
  UNIQUE(event_id,recipient_id,channel)
) STRICT;

CREATE TABLE push_bindings (
  provider TEXT NOT NULL, device TEXT NOT NULL, binding_id TEXT NOT NULL,
  user_id TEXT NOT NULL, role TEXT NOT NULL CHECK(role IN('client','master')),
  boundary TEXT, token_digest TEXT NOT NULL, session_digest TEXT NOT NULL, sealed TEXT NOT NULL,
  PRIMARY KEY(provider,device), UNIQUE(provider,binding_id), UNIQUE(provider,token_digest)
) STRICT;

CREATE TABLE push_unbound_sessions (
  provider TEXT NOT NULL, device TEXT NOT NULL, session_digest TEXT NOT NULL,
  PRIMARY KEY(provider,device,session_digest)
) STRICT;

CREATE TABLE push_invalid_tokens (
  provider TEXT NOT NULL, token_digest TEXT NOT NULL,
  PRIMARY KEY(provider,token_digest)
) STRICT;

CREATE TABLE master_state (
 master_id TEXT PRIMARY KEY NOT NULL REFERENCES users(user_id), debt_amount TEXT, threshold_amount TEXT, refusal_streak INTEGER CHECK(refusal_streak>=0),
 CHECK(debt_amount IS NOT NULL OR threshold_amount IS NOT NULL OR refusal_streak IS NOT NULL),
 CHECK(debt_amount IS NULL OR debt_amount='0' OR (debt_amount NOT GLOB '*[^0-9]*' AND debt_amount GLOB '[1-9]*')),
 CHECK(threshold_amount IS NULL OR threshold_amount='0' OR (threshold_amount NOT GLOB '*[^0-9]*' AND threshold_amount GLOB '[1-9]*'))
) STRICT;

CREATE TABLE recipient_preferences (
 user_id TEXT NOT NULL, role TEXT NOT NULL CHECK(role IN('client','master','admin')), events_payload TEXT, channels_payload TEXT, sound_requested INTEGER CHECK(sound_requested IN(0,1)),
 locale TEXT CHECK(locale IN('th','ru','en')), locale_revision INTEGER CHECK(locale_revision>0), locale_selections_payload TEXT, PRIMARY KEY(user_id,role),
 CHECK((events_payload IS NULL AND channels_payload IS NULL AND sound_requested IS NULL) OR (events_payload IS NOT NULL AND channels_payload IS NOT NULL AND sound_requested IS NOT NULL)),
 CHECK((locale IS NULL AND locale_revision IS NULL AND locale_selections_payload IS NULL) OR (locale IS NOT NULL AND locale_revision IS NOT NULL AND locale_selections_payload IS NOT NULL AND json_valid(locale_selections_payload))),
 CHECK(events_payload IS NOT NULL OR locale IS NOT NULL)
) STRICT;

CREATE TABLE event_scope (scope_kind INTEGER NOT NULL, scope_id TEXT NOT NULL, event_sequence INTEGER NOT NULL REFERENCES domain_events(event_sequence) ON DELETE CASCADE,
 source_mask INTEGER NOT NULL CHECK((scope_kind=1 AND source_mask BETWEEN 1 AND 255) OR (scope_kind=2 AND source_mask BETWEEN 1 AND 1023) OR (scope_kind=3 AND source_mask BETWEEN 1 AND 1) OR (scope_kind=4 AND source_mask BETWEEN 1 AND 63) OR (scope_kind=5 AND source_mask BETWEEN 1 AND 1) OR (scope_kind=6 AND source_mask BETWEEN 1 AND 1) OR (scope_kind=7 AND source_mask BETWEEN 1 AND 1) OR (scope_kind=8 AND source_mask BETWEEN 1 AND 1) OR (scope_kind=9 AND source_mask BETWEEN 1 AND 1) OR (scope_kind=10 AND source_mask BETWEEN 1 AND 1) OR (scope_kind=11 AND source_mask BETWEEN 1 AND 1) OR (scope_kind=12 AND source_mask BETWEEN 1 AND 1) OR (scope_kind=13 AND source_mask BETWEEN 1 AND 1) OR (scope_kind=14 AND source_mask BETWEEN 1 AND 1) OR (scope_kind=15 AND source_mask BETWEEN 1 AND 1) OR (scope_kind=16 AND source_mask BETWEEN 1 AND 1) OR (scope_kind=17 AND source_mask BETWEEN 1 AND 1) OR (scope_kind=18 AND source_mask BETWEEN 1 AND 1) OR (scope_kind=19 AND source_mask BETWEEN 1 AND 1) OR (scope_kind=20 AND source_mask BETWEEN 1 AND 1) OR (scope_kind=21 AND source_mask BETWEEN 1 AND 1) OR (scope_kind=22 AND source_mask BETWEEN 1 AND 1) OR (scope_kind=23 AND source_mask BETWEEN 1 AND 1) OR (scope_kind=24 AND source_mask BETWEEN 1 AND 1) OR (scope_kind=25 AND source_mask BETWEEN 1 AND 1) OR (scope_kind=26 AND source_mask BETWEEN 1 AND 3) OR (scope_kind=27 AND source_mask BETWEEN 1 AND 3) OR (scope_kind=28 AND source_mask BETWEEN 1 AND 1) OR (scope_kind=29 AND source_mask BETWEEN 1 AND 7)), PRIMARY KEY(scope_kind,scope_id,event_sequence)) STRICT, WITHOUT ROWID;

CREATE UNIQUE INDEX one_current_catalog ON catalog_revisions(is_current) WHERE is_current=1;

CREATE UNIQUE INDEX one_linked_job ON jobs(linked_job_id) WHERE linked_job_id IS NOT NULL;

CREATE UNIQUE INDEX one_payout_per_job ON financial_obligations(job_id) WHERE kind='payout';

CREATE INDEX saved_translations_request ON saved_translations(request_id) WHERE request_id IS NOT NULL;

CREATE INDEX push_bindings_recipient ON push_bindings(provider,user_id,role);

CREATE INDEX p01_event_type_sequence ON domain_events(type);

CREATE INDEX p01_event_actor_role_type ON domain_events(actor_id,actor_role,type);

CREATE INDEX p01_event_type_subject ON domain_events(type,subject_id);

CREATE INDEX p01_event_type_time ON domain_events(type,at);

CREATE INDEX p01_active_jobs ON jobs(state,job_id) WHERE state IN ('published','reserved','assigned','working','client_accepted');

CREATE INDEX p01_competing_offers ON offers(job_id,chat_id) WHERE state<>'selected';

CREATE INDEX p01_open_offer_chats ON offers(job_id,chat_id) WHERE state='open';

CREATE INDEX p01_open_financial_obligations ON financial_obligations(obligation_id) WHERE settled=0 AND amount<>'0';

CREATE INDEX p01_open_payment_operations ON payment_operations(operation_id)
  WHERE instr(operation_payload,'["status",["string","pending"]]')>0 OR instr(operation_payload,'["status",["string","unknown"]]')>0;

CREATE INDEX p01_open_transfer_attempts ON transfer_attempts(attempt_id)
  WHERE instr(attempt_payload,'["status",["string","pending"]]')>0 OR instr(attempt_payload,'["status",["string","unknown"]]')>0;

CREATE INDEX p01_retention_deadline ON retention_records(deadline,fact_id) WHERE deadline IS NOT NULL;

CREATE INDEX p01_live_delivery ON deliveries(channel,status,delivery_id) WHERE status IN ('requested','pending','failed');

CREATE INDEX p01_non_erased_chat_rows ON chat_messages(chat_id,message_id) WHERE photo_ids_payload<>'{"version":1,"value":["null"]}';

CREATE INDEX p01_job_threads ON chat_threads(job_id,chat_id) WHERE job_id IS NOT NULL;

CREATE INDEX p01_support_basis_threads ON chat_threads(basis,basis_id,chat_id) WHERE basis_id IS NOT NULL;

CREATE INDEX p01_events_subject_type ON domain_events(subject_id,type);

CREATE INDEX p01_financial_job ON financial_obligations(job_id);

CREATE INDEX p01_translation_message ON saved_translations(message_id) WHERE message_id IS NOT NULL;

CREATE INDEX p01_ledger_master ON ledger_entries(master_id);

CREATE INDEX p01_open_repayment_master ON debt_repayments(master_id,request_id) WHERE status IN ('requested','agreed');

CREATE INDEX p01_refusal_master ON refusal_records(master_id);

CREATE INDEX p01_event_operation ON domain_events(operation_id,type);

CREATE INDEX event_scope_owner ON event_scope(event_sequence);

CREATE INDEX jobs_active_due ON jobs(active_due_at,job_id) WHERE active_due_at IS NOT NULL;

CREATE INDEX photo_work ON photo_metadata(business_ref_kind,lifecycle_state,business_ref_id,photo_id) WHERE lifecycle_state IS NOT NULL AND lifecycle_state<>'erased' AND business_ref_kind<>'profile';

CREATE INDEX photo_frozen ON photo_metadata(photo_id) WHERE lifecycle_state='frozen';

CREATE INDEX inbox_recipient ON inbox_messages(recipient_id);

CREATE INDEX deliveries_recipient ON deliveries(recipient_role,recipient_id);

CREATE UNIQUE INDEX translation_verified ON saved_translations(message_id,target,provider_version) WHERE source_verified=1;

CREATE UNIQUE INDEX receipt_number_value ON domain_events(receipt_public_number) WHERE receipt_public_number IS NOT NULL;

CREATE UNIQUE INDEX receipt_number_identity ON domain_events(receipt_fact_id) WHERE receipt_fact_id IS NOT NULL;

CREATE INDEX receipt_pending ON debt_repayments(numbering_pending_order,receipt_id) WHERE receipt_id IS NOT NULL AND numbering_pending_order IS NOT NULL;

CREATE TRIGGER consumed_claims_no_update BEFORE UPDATE ON consumed_claims BEGIN SELECT RAISE(ABORT,'immutable claim'); END;

CREATE TRIGGER consumed_claims_no_delete BEFORE DELETE ON consumed_claims BEGIN SELECT RAISE(ABORT,'immutable claim'); END;

CREATE TRIGGER policies_no_update BEFORE UPDATE ON policies BEGIN SELECT RAISE(ABORT,'immutable policy'); END;

CREATE TRIGGER policies_no_delete BEFORE DELETE ON policies BEGIN SELECT RAISE(ABORT,'immutable policy'); END;

CREATE TRIGGER events_no_delete BEFORE DELETE ON domain_events BEGIN SELECT RAISE(ABORT,'immutable event'); END;

CREATE TRIGGER ledger_no_update BEFORE UPDATE ON ledger_entries BEGIN SELECT RAISE(ABORT,'immutable ledger'); END;

CREATE TRIGGER ledger_no_delete BEFORE DELETE ON ledger_entries BEGIN SELECT RAISE(ABORT,'immutable ledger'); END;

CREATE TRIGGER refusals_no_update BEFORE UPDATE ON refusal_records BEGIN SELECT RAISE(ABORT,'immutable refusal'); END;

CREATE TRIGGER refusals_no_delete BEFORE DELETE ON refusal_records BEGIN SELECT RAISE(ABORT,'immutable refusal'); END;

CREATE TRIGGER inbox_no_update BEFORE UPDATE ON inbox_messages BEGIN SELECT RAISE(ABORT,'immutable inbox'); END;

CREATE TRIGGER inbox_no_delete BEFORE DELETE ON inbox_messages BEGIN SELECT RAISE(ABORT,'immutable inbox'); END;

CREATE TRIGGER chat_purges_no_update BEFORE UPDATE ON chat_content_purges BEGIN SELECT RAISE(ABORT,'immutable communication purge'); END;

CREATE TRIGGER chat_purges_no_delete BEFORE DELETE ON chat_content_purges BEGIN SELECT RAISE(ABORT,'immutable communication purge'); END;

CREATE TRIGGER chat_purges_assignment BEFORE INSERT ON chat_content_purges
WHEN NOT EXISTS (
 SELECT 1 FROM jobs j JOIN chat_threads t ON t.job_id=j.job_id JOIN domain_events e ON e.event_id=NEW.assignment_event_id
 WHERE j.job_id=NEW.job_id AND j.selected_chat_id=NEW.selected_chat_id AND t.chat_id=NEW.chat_id AND t.mode='closed'
 AND e.type='master_assigned' AND e.subject_id=j.job_id AND e.at<=NEW.at
) BEGIN SELECT RAISE(ABORT,'unconfirmed communication purge'); END;

CREATE TRIGGER events_no_update BEFORE UPDATE ON domain_events
WHEN COALESCE((
 OLD.type='operation:message' AND NEW.event_id IS OLD.event_id AND NEW.event_sequence IS OLD.event_sequence
 AND NEW.operation_id IS OLD.operation_id AND NEW.type IS OLD.type AND NEW.subject_id IS OLD.subject_id
 AND NEW.actor_id IS OLD.actor_id AND NEW.actor_role IS OLD.actor_role AND NEW.at IS OLD.at
 AND NEW.recipients_payload IS OLD.recipients_payload AND NEW.roles_payload IS OLD.roles_payload
 AND NEW.facts_payload IS OLD.facts_payload AND NEW.context_payload IS OLD.context_payload
 AND NEW.receipt_fact_id IS OLD.receipt_fact_id AND NEW.receipt_public_number IS OLD.receipt_public_number
 AND NEW.timers_payload IS OLD.timers_payload AND NEW.retentions_payload IS OLD.retentions_payload AND NEW.policy_version IS OLD.policy_version
 AND json_extract(OLD.proof_payload,'$.value[1][0][1][1]')='message'
 AND EXISTS (
   SELECT 1 FROM json_tree(OLD.proof_payload) n WHERE n.type='array'
   AND CASE WHEN n.type='array' THEN json_extract(n.value,'$[0]') END='original'
   AND json_extract(n.value,'$[1][0]')='string'
   AND json_replace(OLD.proof_payload,n.fullkey||'[1]',json('["null"]'))=NEW.proof_payload
 )
 AND EXISTS (
   SELECT 1 FROM chat_content_purges p, json_each(p.message_ids_json) m
   WHERE m.value=(SELECT json_extract(n.value,'$[1][1]') FROM json_tree(OLD.proof_payload) n
     WHERE CASE WHEN n.type='array' THEN json_extract(n.value,'$[0]') END='id')
   AND p.chat_id=(SELECT json_extract(n.value,'$[1][1]') FROM json_tree(OLD.proof_payload) n
     WHERE CASE WHEN n.type='array' THEN json_extract(n.value,'$[0]') END='chatId')
 )
),0)=0 BEGIN SELECT RAISE(ABORT,'immutable event'); END;

CREATE TRIGGER translation_source_invalidate AFTER UPDATE OF original,original_language,chat_id,photo_ids_payload ON chat_messages WHEN OLD.original IS NOT NEW.original OR OLD.original_language IS NOT NEW.original_language OR OLD.chat_id IS NOT NEW.chat_id OR OLD.photo_ids_payload IS NOT NEW.photo_ids_payload BEGIN UPDATE saved_translations SET source_verified=0 WHERE message_id=OLD.message_id AND source_verified=1; END;

CREATE TRIGGER translation_cache_invalidate AFTER UPDATE OF message_id,request_id,target,provider_version,source_fingerprint,claim_id,status,at,pending_until,translated,error_code ON saved_translations WHEN NEW.source_verified=1 BEGIN UPDATE saved_translations SET source_verified=0 WHERE translation_id=NEW.translation_id; END;

CREATE TRIGGER receipt_number_monotone BEFORE INSERT ON domain_events WHEN NEW.type='operation:receipt_number' AND EXISTS(
 SELECT 1 FROM domain_events WHERE receipt_public_number IS NOT NULL AND receipt_public_number>=NEW.receipt_public_number AND receipt_public_number<=substr(NEW.receipt_public_number,1,6)||'99999999'
) BEGIN SELECT RAISE(ABORT,'non-monotone receipt number'); END;

CREATE INDEX event_scope_exact_context ON event_scope(scope_kind,scope_id,event_sequence) WHERE scope_kind IN (1,26) AND (source_mask & 1)<>0;
