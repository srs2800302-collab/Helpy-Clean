export const notificationPriority = {
  job_published:'double', initial_offer_sent:'double', price_adjustment_requested:'double',
  final_application_sent:'double', master_selected:'double', master_assigned:'double',
  refusal_recorded_warning:'double', repeated_refusal_warning:'double', payment_requested:'double',
  correction_requested:'double', cancellation_requested:'double', resolution_opened:'double',
  negotiation_reminder:'double', cancellation_reminder:'double', inactivity_reminder:'double',
  payout_requested:'double', debt_repayment_requested:'double', contact_requested:'double',
  inactivity_threshold_reached:'double',
  chat_message:'single', price_adjustment_approved:'single', price_adjustment_rejected:'single',
  master_voluntary_refusal:'single', payment_status:'single', completion_confirmed_by_client:'single',
  evidence_submitted:'single', completed:'single', cancellation_response:'single', resolution_decided:'single',
  debt_repayment_agreed:'single', debt_repayment_received:'single', debt_repayment_closed:'single',
  support_opened:'single', inbox_message:'single',
  chat_closed:'silent', negotiations_closed:'silent', publication_closed:'silent',
  reservation_released:'silent', refusal_streak_reset:'silent', feedback_received:'silent', support_closed:'silent',
} as const;

export const notificationSignal = {
  duration:0.52, repeatOffset:1.52,
  tones:[{frequency:523.25,start:0,duration:0.16},{frequency:659.25,start:0.12,duration:0.17},{frequency:783.99,start:0.24,duration:0.28}],
} as const;
