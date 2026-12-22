# F5 Static UI Localization

The source remains `packages/contracts/lib/src/catalog.json`, shared by Admin
and Flutter. No machine translator is invoked while rendering or switching the
interface language. Existing owner-approved F4 service-order terminology is
unchanged. This record is not approval of dynamic launch catalogue content.

## Preparation

Google Translate candidates were obtained on 2026-11-29 for the English settings
labels in two actual requests to `translate.googleapis.com/translate_a/single`
with `client=gtx`, `sl=en`, `tl=th` or `tl=ru`, `dt=t`. Inputs contained only static
technical labels, no credentials or user data. The requests and returned
candidates are recorded in the development tool transcript.

Candidates were checked against F5 sections 3.2-3.3 and 9, not blindly applied.
In particular, a default debt threshold is a global default, not a loan default;
retention is storage of records, not financial withholding; publication is a
service-job publication, not a printed publication; history is an application's
record list; False Call is the already defined service-job outcome, not a
telephone call. These contextual corrections do not introduce new business
meanings. An unresolved meaning must be referred to the owner before release.

## Semantic Inventory

| Keys | UI context and meaning checked in TH/RU/EN |
|---|---|
| paymentMethod, fundsState | Read-only Resolution payment route and held/releasable/allocated funds, not proof of receipt or an editable financial outcome. Exact saved rates and FAP remain separate. |
| cancellationClassification, remainingWork | Saved cancellation category and each identified party's own remaining-work statement. Partial work is distinct from ordinary or unclassified cancellation and False Call. No inferred agreement between the parties. |
| workStopped, financialConsent, noCancellationResponse | Two independent saved boolean answers, including explicit No. A missing response has its own text and is never rendered as No. TH/RU/EN distinguish work cessation from financial consent. |
| systemSettings | Separate protected Policy page, not catalogue editing or an administrative account manager. |
| policyParameter, policyChange | R66 settings columns: «Параметр» / “Parameter” / «พารามิเตอร์» identifies the setting; «Изменение» / “Change” / «การเปลี่ยนแปลง» identifies the edit controls. Neither label implies publication or a change to an existing revision. |
| repaymentDetails | «Реквизиты / действие» / “Details / action” / «รายละเอียด / การดำเนินการ» describes account data or payment action, separate from the instruction and from any proof that payment occurred. |
| manualAddressCheck | The manual draft still needs map verification: «Найдите этот адрес на карте и подтвердите точку.» / “Find this address on the map and confirm its location.” / «ค้นหาที่อยู่นี้บนแผนที่และยืนยันตำแหน่ง». No locale implies that the previous point is valid. |
| individualKey, confirmAccess | Employee-specific additional access proof. Not a shared password, a new account or a substitute for the administrative session. The value is cleared after submission and never redisplayed. |
| effectiveFrom | Effective timestamp of a new immutable Policy revision, not alteration of an existing deadline. |
| policyPublication, policyPayment, policyFinance, policyCancellation, policyHistory, policyAttachments | Visual groups for the existing publication, payment, finance, cancellation, record-storage and attachment/language parameters. |
| policyConditions | New settings apply to new snapshots and timers; existing snapshots and deadlines remain unchanged. Not a promise to retroactively recalculate obligations. |
| policyRetentionNotice | A retention edit is not a delete command. Applicable legal restrictions and existing record-specific limits remain effective. |
| fixedRecoveryNotice | The fixed 70 percent recovery rule is informational and has no editable control; its business formula remains server-owned. |
| seconds, days, years | Explicit units, distinguishing timer seconds from retention periods and calendar years. |
| policyPositiveInteger | Representation and dependency guidance, with server validation. Not a new maximum period or automatic business outcome. |
| policyRateRange | Exact rates from zero through one hundred percent. Editing does not rewrite old financial snapshots. |
| policyMoneyRange | Whole nonnegative THB. A zero Cash threshold does not prohibit noncash work. |
| policyInitialDuration, policyInitialAutoClose | Initial publication timer and its auto-close flag, captured when that timer begins. |
| policyRepeatDurations, policyRepeatFloor | Ordered repeat periods and repeat floor, not independent chat TTLs. |
| policyNegotiationFirstReminder, policyNegotiationRepeatReminder | First and subsequent reminders for the waiting party, not an automatic refusal or deadline extension. |
| policyPaymentSelectionTimeout, policyProviderConfirmation | Distinct customer selection and provider confirmation periods. Unknown provider outcomes are not represented as failures. |
| policyClientPaymentRoutes, policyMasterPayoutRoutes | Separate customer payment methods and provider payout routes; Cash is not a platform payout method. |
| policyCommission, policyGlobalDebtThreshold | Commission setting and global default Cash debt threshold. Neither is an editable recovery coefficient. |
| policyMutualCancellationFee, policyFalseCallFee, policyFalseCallMasterShare | Existing mutually agreed cancellation and False Call rates; no additional fee or new outcome is introduced by these labels. |
| policyCancellationResponse, policyCancellationReminder | Response and reminder intervals for cancellation, not ordinary negotiation timing. |
| policyInactivityFirstReminder, policyInactivityRepeatReminder, policyInactivityThreshold | Inactivity reminders and eligibility for review; reaching the threshold does not imply completion, refund or payout. |
| policyHistoryLimit | Number of displayed history entries, not destruction of canonical records. |
| policyCommunicationRetention, policyEvidenceRetention | Independent communication and evidence retention categories and their existing anchors. |
| policyFinancialRetention, policyAuditRetention, policyAccountRetention | Storage periods for financial, audit and account records; not debt withholding, immediate deletion or an erasure authority. |
| policySupportRequestPhotoLimit | Number of optional photos on a contact request form; not the working/support-message photo policy. |
| policyLocales | Interface language configuration, independent of identity and the mandatory three-edition content approval rule. |
| cash, bankTransfer, wallet, card, promptpay | Human-readable names of the existing typed payment routes. No provider endpoint, credential or capability is implied by a checked setting. |

## Executable Checks

`packages/contracts/test/f4-contracts.test.mjs` checks every current UI key against
the combined F4 and F5 semantic inventories and checks equal nonempty TH/RU/EN
key sets. Existing exact tests retain the owner-approved F4 terminology.
`apps/admin/test/f5-system-settings.test.mjs` exercises language switching with
unsaved values, typed controls, the individual access boundary, real HTTP and
D1 publication. These tests do not certify all F5 acceptance requirements.

## P And Final F5 Correction

| Keys | Meaning checked across TH/RU/EN |
|---|---|
| paymentMethods, paymentInstruction | Independent payment-method settings and instructions for the applicable method. An instruction is not a payment confirmation or receipt. |
| paymentRecipient, paymentBank, paymentAccount, paymentPromptPayId | Recipient, bank, account number and PromptPay identifier are separate configuration fields; none is the master or the staff login. |
| paymentQr, paymentAction, saveQr | PNG payment QR, HTTPS payment action and local image saving. Saving a picture does not perform a payment. |
| instructionHistory | Historical instructions are explicitly no longer valid for payment; display does not reactivate them. |
| event_support_closed | The user closed the support conversation; not a support-screen navigation event or a repayment outcome. |
| pushNewMessage, pushSystemNotification | Generic notification text with no protected message contents or actor identifiers. |
| addressPublicHint | Historical public-field caption; not a permission indicator, and no longer rendered in the address form. |
| clearMap, mapLicense | Clears only the selected map point; attribution text is non-interactive and license details are separate. |
| addressOriginalHint | Provider supplied an original name without an English equivalent; manually check or refine it, without inventing a translation. |
| receiptNumberPending | An authorized receipt exists but no public number has been assigned; not an access denial or a payment status. |
| zoomPhotoIn, zoomPhotoOut | Accessible labels for the two magnifier icons; neither action changes or replaces the image. |

## Native Address And Map Additions

Additional static technical candidates were obtained from the same Google
Translate endpoint in English-to-Thai and English-to-Russian requests during
development of the real Flutter address component. Context correction is
essential: `addressFloor` is a building storey, not flooring material;
`viewPoint` is an imperative to view a selected map point, not a scenic viewpoint;
`jobIdentifier` refers to a service job, not a vacancy; `manualPointHint` refers to
OS geolocation permission, not permission to place an order. The original
F4 owner-approved service-order vocabulary remains untouched.

| Keys | Meaning checked across TH/RU/EN |
|---|---|
| localWorkspace | Explicit isolated localTest integration entry, not production login/onboarding or fabricated business success. |
| addressMap, choosePoint, confirmPoint, removePoint, savedPoint, noPoint, viewPoint | Address/map component and explicit point actions; cancellation does not confirm or alter the previous value. |
| addressBuilding, addressFloor, addressUnit, addressPrivateDetails | Optional closed building/storey/room data, separate from the public district/street. Existing full-address text is not heuristically parsed into public data. |
| publicAddressHelp | Explains exactly which field is public and which optional fields remain private until their authorized disclosure stage. |
| mapUnavailable, geocodingFailed | Real failure states; manual entry, the confirmed point and the draft remain usable. No invented successful geocoding result is implied. |
| confirmedSession, jobIdentifier | Server-confirmed identity/context and an existing service-job identifier used by the controlled integration entry. A local role choice is not an authority. |
| manualPointHint | Manual pin selection requires no OS location permission; it does not add Protected Trip or automatic device tracking. |
| readOnly, saveAddress | View-only master/published-state component versus an explicit draft mutation through the existing API. |
| mutationUncertain | An unconfirmed mutation is not a confirmed failure or success. Explicit retry uses the same saved operation, not a new business intent. Actual en-to-th/en-to-ru Google candidates were obtained on 2026-11-30; the Thai sentence was clarified to describe checking the original operation. No user data was submitted. |

## Conversation Interface

Actual English-to-Thai and English-to-Russian Google candidates were obtained for
the following static strings. Context corrections preserve the Helpy brand,
service-provider meaning of Master (not a teacher/captain), conversation meaning
of dialogs (not modal boxes), and the canonical Final Application term. No user
messages, credentials or private data were sent for these static translations.

| Keys | Meaning checked across TH/RU/EN |
|---|---|
| dialogs, noDialogs | Server-authorized conversation list, restored without guessing a chat identifier. |
| supportTeam, supportChat | Official Helpy support identity, never the personal employee identity. |
| temporaryChat, workingChat, closedChat | Server-confirmed modes; closing the screen is not a server closure. |
| sendMessage, writeMessage | Explicit original-message mutation through the existing message operation. |
| endNegotiation, confirmEndNegotiation | Explicit confirmed termination, offer/Final Application consequences and possible once-only refusal accounting. Cancel does nothing. |
| closeSupport, confirmCloseSupport | Explicit closure of an authorized support conversation; history remains and obligations are not changed by chat closure. |
| translationFailed, messageRejected | Real typed failures with original/manual input retained, not a successful substitute translation or send. |
| chatDeadline, closeWindowNotice | Saved server deadline in explicit UTC; leaving the screen does not change deadlines or end the conversation. |

## Contact Requests

Actual Google en-to-th/en-to-ru candidates were obtained on 2026-11-30 for these
static strings only. Context corrections are material: HELPY remains the brand;
contact requests are requests for support, not requests to reveal contacts;
withdraw means revoke the pending request, not withdraw money (the raw Russian
candidate incorrectly proposed a withdrawal of funds). Thai support terminology
matches the existing help team rather than generic financial support.

| Keys | Meaning checked across TH/RU/EN |
|---|---|
| contactHelpy, supportRequests, supportReason | Explicit form and saved reason, separate from a conversation, Inbox or Feedback. |
| sendSupportRequest, withdrawSupportRequest | Explicit create/revoke operations; opening/cancelling an unsent form creates no request. |
| requestPending, requestOpened, requestWithdrawn | Server-confirmed request lifecycle, not guessed delivery/payment states. |
| openSupportChat, supportRequestNotice | Only authorized HELPY staff opens the chat after a request; user navigation alone grants no messaging right. |
| supportRequestBlockedChat, supportRequestBlockedPending | Voluntary support submission blocked by a live conversation or pending contact request; direct conversation and withdrawal remain available. RU/EN/TH static labels, no new business status. |
| photoAttachments, addPhoto | Optional selected image attachments, not the catalogue's photo-requirement editor or a public image URL. |

## Financial Views And Inbox

These additions were reviewed directly in their server-confirmed UI context.
No new Google/provider candidate request is claimed for this slice. They do not
change the owner-approved F4 service-order terminology or approve dynamic content.
The native activity widget checks immediate TH/RU/EN redisplay with no mutation;
the Chrome recovery scenario retains an unsent receipt draft in all three locales.

| Keys | Meaning checked across TH/RU/EN |
|---|---|
| finance, platformInbox, notificationPreferences | Separate financial facts, addressed platform messages and the current role's preferences. Inbox is not Support Chat, Feedback or email. Thai การเงิน / กล่องข้อความ and Russian Финансы / Входящие keep those functions separate. |
| loadMore, saveChanges | Explicit bounded next-page read versus explicit persistence. Loading a page never retries a financial command. |
| outstandingDebt, useGlobalThreshold | Existing outstanding debt in whole THB and removal of an individual override in favor of the server's global threshold. Not a new credit limit, repayment or debt write-off. |
| cashAvailable, noncashOnly | Server-confirmed Cash order eligibility only. The interface does not calculate eligibility or infer success from a selected route. |
| payout, refund, compensation, repayment | Outgoing remuneration, return of paid funds, accepted Resolution compensation, and repayment of a master's debt. Russian погашение / Thai การชำระหนี้ are not a cash withdrawal. |
| providerPending, providerUnknown, providerSuccess, providerFailed | Awaited, unknown, confirmed-success and confirmed-failure outcomes are distinct. Unknown explicitly blocks a new transfer and is not translated as a definite failure. |
| readyForExecution, repaymentAgreed, repaymentReceived | Saved obligation awaiting execution, agreed repayment, actual receipt. An agreement is not a receipt and completion is not proof of provider payment. |
| receipt, agreement, financeEvidence | Receipt identity, accepted agreement, and its limited evidence/reference. Not raw bank credentials or a replacement for financial/provider authority. |
| actuallyReceived, receiveRepayment | Explicit confirmation of actual receipt of precisely the submitted amount. Thai ได้รับเงินจริง and Russian фактическое получение exclude a promise or planned payment. The checkbox starts unchecked. |
| requestRepayment, agreeRepayment, closeRepayment | Explicit request, administrative agreement and closure of a request; closing support or navigating away does none of these. |
| notificationSound, noChannel, systemEvent | Sound is only requested where the OS allows it; no channel promises no external delivery. Addressed Inbox events remain available without push permission. |
| deliveryState, deliveryConfirmed, deliveryFailed | Current channel attempt state is separate from the event's financial status. A channel acknowledgement does not promise device display, physical exactly-once delivery or sound; failure is a confirmed channel result, not a financial reversal. |
| event_job_published, event_initial_offer_sent, event_final_application_sent | Published service-job availability, an initial offer and the existing Final Application. These are not employment vacancies or a new kind of application. |
| event_chat_message, event_chat_closed, event_negotiations_closed | A saved new-message event, explicit conversation closure and negotiation closure. No private message text is included in the system-event label. |
| event_price_adjustment_requested, event_price_adjustment_approved, event_price_adjustment_rejected | A requested adjustment and its accepted or declined result. Merely requesting an adjustment does not mean the price was changed. |
| event_master_selected, event_master_assigned | Selection and confirmed assignment are different server facts. Neither locale implies assignment merely on selection/reservation. |
| event_master_voluntary_refusal, event_refusal_recorded_warning, event_repeated_refusal_warning, event_refusal_streak_reset | Actual refusal, once-recorded warning, repeated-refusal warning and confirmed counter reset. A reminder or window closure does not count as refusal. |
| event_publication_closed, event_reservation_released | Closure of a publication and release of its reserve, not cancellation or refund of completed work. |
| event_payment_status, event_payment_requested, event_payout_requested | Changed confirmed financial status, requested payment and a saved payout attempt. The status is rendered separately; a prepared attempt is not labeled paid. |
| event_completion_confirmed_by_client, event_correction_requested, event_evidence_submitted, event_completed | Client acceptance, requested correction, submitted work evidence and completed lifecycle. The established distinction between acceptance and completion remains intact. |
| event_cancellation_requested, event_cancellation_response, event_resolution_opened, event_resolution_decided | Cancellation request/response and opening/decision of the accepted Resolution process. None of the labels creates an automatic financial outcome. |
| event_negotiation_reminder, event_cancellation_reminder, event_inactivity_reminder | Reminders about the waiting negotiation, cancellation response or job activity. No translated wording imposes a new deadline or automatic closure. |
| event_debt_repayment_requested, event_debt_repayment_agreed, event_debt_repayment_received, event_debt_repayment_closed | The four existing repayment facts; only received is actual repayment. Unknown provider state is not substituted for received. |
| event_support_opened, event_inbox_message, event_feedback_received, event_contact_requested | HELPY-opened conversation, existing Inbox message, platform feedback and a contact request remain distinct. The staff member's identity is not part of any translated label. |

## Audit And Diagnostic Controls

These are static technical labels, reviewed in the protected read-only page;
no new external translation request or owner approval of product wording is claimed.

| Keys | Meaning checked across TH/RU/EN |
|---|---|
| auditDiagnostics, auditLog, technicalDiagnostics | The protected audit/diagnostic page separates immutable business facts from bounded technical samples; neither label implies an editable console or a second lifecycle ledger. |
| periodFrom, periodTo, operationType, resultStatus, identifier | Explicit local-time period and typed read-only filters. An identifier is a correlation/resource/operation reference, not a credential or execution authority. |
| actor, previousValue, newValue | Confirmed actor and permitted before/after values of an audited change. Verifiers, credentials and private event proof are never rendered by these controls. |
| latencyMs, correlationId | Measured milliseconds and a safe diagnostic identifier. The latter is not a session or an idempotency key. |
| readiness, capabilityNotice | Dependency checks are distinguished from configured capabilities and from public process liveness. No wording promises real-provider availability or measured production reliability. |
| activeResolutions, negotiationTime, cancellationTime | Counts and elapsed seconds from confirmed stored facts, not new business deadlines or client-side financial calculations. |
| retentionEligible, retentionBlocked | An evaluation permits only a separately authorized scoped action; eligibility is not completed erasure, and a restriction is not a delete command. |
## R60 — смысловая сверка итоговой дельты

Источник остаётся единым TS/Dart каталогом. В `.f5-evidence/corrective-r60-03/google-static-candidates.json`
сохранены два реальных запроса Google Translate: 96 общедоступных статических
английских подписей → RU и TH, 192 кандидата. Частные данные, имена, переписка,
адреса и credentials не передавались. Сервис не используется при смене языка UI.
Машинные кандидаты сверены с контекстом R60; они не импортируются автоматически.
Например, `inspectCase` — дело Resolution, не история болезни; `policyRepaymentRoutes`
— независимые способы погашения долга, не «основные» маршруты выплат;
`managementProof` — собственное подтверждение допуска, не передача чужого секрета;
`timeAccuracy` — точные сохранённые секунды, не буквальный перевод слова wire;
retention — хранение записей, не удержание денег. TH согласован с теми же границами.
Дополнительные изменённые подписи времени/Cash и метрик сверяются отдельно в
`google-static-followup.json`. Динамический опубликованный каталог и оригиналы
пользователей не являются статическими подписями и не переписываются.

| Ключи | Смысл и проверенная граница TH/RU/EN |
|---|---|
| effectiveDebtThreshold, individualDebtThreshold, globalSource, individualSource | Действующий порог и источник только из серверного DTO; индивидуальный приоритет не выводится по совпадению сумм. |
| repaymentAmount, amount, agreedAmount, requestedAmount, receivedAmount, awaitingReceipt, receivedAt, repaymentUnavailable | Сумма запроса, согласования и реального получения различимы. Согласование ожидает квитанцию; exact THB и дата не зависят от языка. |
| cashAvailable, noncashOnly, outstandingDebt | Допуск именно наличных заказов и долг перед HELPY; отсутствие Cash не обещает доступность другого способа по Policy. |
| policyRepaymentRoutes, acceptCash, receivingChannel, receivingReference, receivingBasis, fundsNotReceived, reasonClose | Пять самостоятельных способов погашения; кассовое подтверждение отдельно от документированного безналичного факта/проверенного provider proof. Закрытие запроса не является получением средств. |
| searchMaster, selectRequest, financialHistory | Отдельный поиск мастера для порога; запрос выбирает автора по подтверждённому ID. История не заменяет выбранную операцию. |
| repaymentMasterName, repaymentMasterId, repaymentRequestId, noRepaymentRequests, goRepayment, clearRepaymentSelection | Admin UI-12/UI-13: имя и два разных идентификатора обозначены явно; отсутствие запросов не является повторной инструкцией выбора; обратный переход открывает только подтверждённый связанный запрос при наличии прав поддержки и финансов. |
| copyCoordinates, pointSelected, changePoint, manualAddressCheck | Выбор точки, повторный вход и копирование координат; выбор не является заявлением о сохранении или геокодировании. |
| jobContext | Конкретный заказ услуг и его сохранённое локализованное название; не вакансия и не технический порядок сортировки. |
| all, noRecords, applyFilters | Пустая подтверждённая выборка и применение фильтра не означают ошибку/сохранение/мутацию. |
| minutes, hours, timeAccuracy | Нейтральные единицы селектора; опубликованные значения склоняются. Точная дробь соответствует целым исходным секундам, округления нет. |
| superadmin, administrator | Уровень только из подтверждённой серверной сессии, единый на всех административных страницах. |
| administration, employees, permissions, staffSeats, revokeAccess | Обычные права сотрудников и лимит мест; не новая пользовательская роль. Сотрудник не получает право управлять собой или Superadmin. |
| delegation, delegationScope, delegationUntil, grantDelegation, revokeDelegation, delegationActive, delegationExpired, untilRevoked, stepUpUntil, managementProof | Обычные права отдельно от области делегирования и её срока. Конечный собственный допуск не продлевает делегирование и не переносится между сессиями. |
| emailAddress, emailEnabled, emailVerified, emailUnverified, verifyEmail | Индивидуальный добровольный маршрут важных уведомлений. Введённый адрес не является подтверждённым; без capability/verified/enabled отправки нет. |
| mineInbox, staffInbox, recipient, needsAction, openResource, inspectCase, processedBy, processedAt, notificationsTitle | Свои события и надзор только Superadmin; адресаты/доставка и обработка подтверждаются canonical facts. Переход проверяет конкретный ресурс повторно. |
| deadlineRemaining, deadlineExpired, publicationDeadline, cancellationDeadline, inactivityDeadline, event_inactivity_threshold_reached | Серверные сроки публикации/резерва, ответа и рабочего бездействия; истечение не создаёт автоматического денежного исхода. |
| noNewRequests, activeRequests, completedRequests | Запросы связи до открытия и активные/закрытые обращения различимы; отсутствие новых не означает отсутствие истории. |
| supportTitle, myRequests, requestHelpInfo | Поддержка и мои обращения: форма сразу, переход из настроек, отправка не открывает чат автоматически. |
| searchPlace, locateMe, locationDenied | Поиск публичного района/улицы отдельно от выбранной точки; OS location только по явной команде, отказ сохраняет ручной путь. |
| auditIdentifier, auditIdentifierHelp, diagnosticIdentifier, diagnosticIdentifierHelp, systemComponent | Бизнес-ID против диагностического correlation/hash; ни один не является credential. |
| eventIdentifier, operationIdentifier, subjectIdentifier, attemptIdentifier, agreementIdentifier, copyIdentifier, showRelated | Безопасные идентификаторы для связи подтверждённых фактов, не техническая команда или право доступа. |
| noSamples, accessUnavailable, diagnosticsCapacity, diagnosticsDropped | Нет выборки/нет права/ограниченная диагностическая история. Чтение БД не доказывает возможность записи, configured не означает operational. |
| sampleCount, metricsPeriod, currentSnapshot, periodFrom, periodTo | Знаменатель и применённый период средних; текущие открытые дела отдельно. Ввод периода и отображение — местное время, ISO UTC остаётся явно технической деталью. |
| historyLimitHelp, communicationRetentionHelp, evidenceRetentionHelp, financialRetentionHelp, auditRetentionHelp, accountRetentionHelp | Лимит видимой истории не удаляет факты; собственные сроки/начала переписки, доказательств, финансов, аудита и аккаунта не смешиваются. |
| supportPhotoHelp, localePolicyHelp | Фото первоначального запроса отдельно от фото заказа/чата; доступные UI-языки не отменяют утверждение TH/RU/EN опубликованного каталога. |
| mutualFeeHelp, falseCallFeeHelp, falseCallShareHelp | Согласованные условия сборов: безналичный заказ, отсутствие дополнительной комиссии, доля от сбора, не полной стоимости. |
| cancellationResponseHelp, cancellationReminderHelp, inactivityFirstHelp, inactivityRepeatHelp, inactivityThresholdHelp | Молчание не согласие, held funds сохраняются; рабочее бездействие допускает рассмотрение без автоматического завершения, возврата или выплаты. |
| checkAddressPoint | R60 UX-17: после изменения района или улицы проверить ранее выбранную точку на карте. RU: «После изменения района или улицы проверьте выбранную точку на карте.» EN: “After changing the district or street, check the selected point on the map.” TH: «หลังจากแก้ไขเขตหรือถนน โปรดตรวจสอบจุดที่เลือกบนแผนที่». Все три редакции предлагают проверить существующую точку, не требуют её обязательного выбора, не утверждают автоматическое изменение координат и не меняют правила сохранения адреса. |

Проверки равенства ключей дополняются реальными Chrome/Flutter сценариями и PNG
трёх языков; сама полнота каталога не объявляется визуальным PASS. Неприменимые
физические OS-контролы не имитируются. Окончательный результат и точные пути
приведены в `F5_R60_CORRECTIVE_STATUS.md` и завершающем `runs.json`.

## R79 Pass5 Semantic Completion

The following existing strings were checked in the conversation, support,
pagination, audit, Inbox and employee controls, against RE04-34. No external
translation request or independent linguistic acceptance is claimed here.
TH/RU/EN retain the same operation, actor, scope and confirmed-state meaning.

| Keys | Actual context and semantic boundary in TH/RU/EN |
|---|---|
| unknownLanguage | Conversation source-language notice: ยังระบุภาษาอย่างน่าเชื่อถือไม่ได้ / Язык достоверно не определён / Language not reliably identified. Unknown is not English or the interface language; no claim about the participant's ability. |
| awaitingReview | Pending contact-request card: รอการพิจารณา / Ожидает рассмотрения / Awaiting review. Not a payment pending state, opened chat or completed support action. |
| requestCompleted, viewConversation | Closed support card: คำขอเสร็จสิ้น / Обращение завершено / Request completed; ดูประวัติการสนทนา / Просмотреть переписку / View conversation. Authorized historical reading, not reopening or sending. |
| reservationDeadline | Conversation header: กำหนดเวลาการจอง / Срок резерва / Reservation deadline. The saved reservation deadline, not a protected-negotiation expiry or proof of financial failure. |
| noMessages, noRequests, noOperations | Confirmed empty conversation, contact-request history and financial history respectively: ยังไม่มีข้อความ / Сообщений пока нет / No messages yet; ยังไม่มีคำขอ / Обращений пока нет / No requests yet; ยังไม่มีรายการ / Операций пока нет / No operations yet. Never substitutes for loading, failure or denied access. |
| shownRecords, shownRecord, shownFewRecords | Shared actual loaded-record count. RU uses запись / записи / записей by count, EN record / records, TH รายการ unchanged. `{count}` is the accepted displayed range, not a server total or next-page size. |
| confirmWithdraw | Contact-request confirmation: ถอนคำขอนี้หรือไม่? / Отозвать обращение? / Withdraw this request? Revokes this pending request only, not a money withdrawal, job cancellation or support-chat closure. |
| copied, copyFailed | Clipboard completion: คัดลอกแล้ว / Скопировано / Copied only after the actual write resolves. Failure offers manual select/copy in all three languages; no false success or business mutation. |
| reviewRequest, openRequest | Inbox context: พิจารณาคำขอ / Рассмотреть обращение / Review request versus เปิดคำขอ / Открыть обращение / Open request. The first reveals a pending authorized request; neither automatically creates a chat or resolves a case. |
| technicalData | Audit detail disclosure: ข้อมูลทางเทคนิค / Технические данные / Technical data. Safe identifiers and exact timestamps, not raw payload, credentials or a second editable ledger. |
| periodMetrics, relatedRecords | Audit: ตัวชี้วัดในช่วงเวลา / Показатели за период / Metrics for the period applies to the actual period. รายการที่เกี่ยวข้อง / Связанные записи / Related records uses `{count}` for accepted linked rows, not an assumed total or deduplication by time. |
| searchById, loadMore20 | Filter placeholder ค้นหาด้วย ID / Поиск по ID / Search by ID retains exact identity. แสดงเพิ่มอีก 20 รายการ / Показать ещё 20 / Show 20 more reads the next bounded page with the applied cursor; never retries a command. |
| personalEmail | Individual Admin delivery block: อีเมลส่วนบุคคล / Индивидуальная почта / Personal email. Not a shared platform mailbox or verified merely because entered; existing enabled/verified/capability checks remain. |
| accessActive, accessRevoked, noEmployees | Employee list: สิทธิ์ใช้งานอยู่ / Доступ активен / Access active versus เพิกถอนสิทธิ์แล้ว / Доступ отозван / Access revoked. The empty state describes assigned employees, not all platform users; history and stable identity survive revocation. |
| occupiedSeats, addEmployee, changeSeats | `{count}` of `{total}` configured employee places, excluding Superadmin; ใช้งาน / Занято / occupied is not a count of logged-in sessions. Adding an employee and changing the seat limit are separate authorized actions, not production account registration. |
| employeeRights, managementDelegation, settingsAccess | Three independent employee-card groups: สิทธิ์ของพนักงาน / Права сотрудника / Employee permissions; การมอบหมายสิทธิ์จัดการ / Делегирование управления / Management delegation; สิทธิ์เข้าถึงการตั้งค่าระบบ / Доступ к системным настройкам / System settings access. Delegation does not grant Policy or replace step-up. |
| keyConfigured, keyNotConfigured, revokeKey | Safe individual-key status: กำหนดรหัสส่วนบุคคลแล้ว / Индивидуальный ключ назначен / Individual key configured and its explicit absence. เพิกถอนรหัสส่วนบุคคล / Отозвать индивидуальный ключ / Revoke individual key revokes only the extra admission, not ordinary access. No saved secret is redisplayed. |
| Forbidden (codes.forbidden) | Resource denial: ไม่อนุญาตให้เข้าถึงข้อมูลนี้ / Доступ к этому ресурсу запрещён / Access to this resource is denied. A valid session remains valid; this is neither session expiry (`Unauthorized`) nor transient infrastructure unavailability. |
| jobScopePhotos | Source-snapshot strip in the existing job conversation: รูปภาพรายละเอียดงาน / Фото ТЗ / Job scope photos. Original client task photos, separate from message attachments and unsent photos; neither a new photo message nor permission to upload in temporary mode. |

The complete failure-code, command and typed audit/resource/financial/delivery
enum check found only `Forbidden` missing in this slice. Its translation is in
the shared catalogue, not a consumer-specific fallback. Generated DTOs continue
to come from the standard generator; these checks do not certify runtime access.


## UI-04 — prepared authentication navigation (2026-12-08)

These additions are manually authored static UI strings, not runtime machine
translations. Native-language review remains pending. They do not enable
production authentication or represent a sent request when no adapter exists.

| Keys | Semantic scope |
|---|---|
| authSignInTitle, authRegisterTitle, authRecoveryTitle | Screen/dialog titles |
| authRegister, authGoogle, authOr, authRecover, authExistingAccount | Email and Google choices, recovery and route navigation |
| authPassword, authShowPassword, authHidePassword, authForgotPassword | HELPY password only; Google password is never collected |
| authInitialPassword | Agreed target email registration model; not a success notice |
| authUnavailable, authFailed, authRequestAccepted | Missing adapter, failed request, or accepted server email request; acceptance is not a session or confirmation of delivery |


UI-11: `supportRequestFilter` names the Admin dialogue filter group; `activeRequests` and `completedRequests` are short symmetric choices, not navigation or new requests. Counts refer to the current dialogue collections.

UI-14: `mobileDebtThreshold` and `mobileOutstandingDebt` label the master-only effective threshold and outstanding debt in whole THB. The three-line Mobile summary orders threshold, debt and server-confirmed `cashAvailable` / `noncashOnly`; the threshold source remains available to authorized Admin only in the UI. Existing Admin labels and server DTO semantics are unchanged.

UI-22: `builtInEquipment` is the canonical built-in appliance routing control (TH/RU/EN), not a change to the meaning of arbitrary catalogue boolean questions. The shared label accompanies a switch; destination comes from the catalogue route.

UI-23: `centimetre` is the shared abbreviation for centimetres (EN cm, RU см, TH ซม.). The numeric format hint `00,0` is not a value. Dimensions retain their existing numeric triplet without conversion.

D09 (причина 7): `delegationInactive` — отсутствие действующего делегирования при `delegation: null`, в том числе после отзыва. Не утверждает, что делегирование выдавалось или истекло. `delegationExpired` — только сохранённая запись с истёкшим сроком (`expiredAt` или достигнутый `expiresAt`); `delegationActive` — действующее срочное или бессрочное делегирование. Черновики флажков не меняют подтверждённый статус.


## D03/D04 — R5, 2026-12-10

The Mobile client and master share the same labels; administrative resource IDs
and underlying lifecycle, notification and authorization rules are unchanged.

| Key | RU | EN | TH | Meaning |
|---|---|---|---|---|
| supportRequestBlockedChat | У вас уже открыт чат поддержки. | You already have an open support chat. | คุณมีแชทช่วยเหลือที่เปิดอยู่แล้ว | Existing chat, not a new request. |
| contactDataWarning | Не указывайте контакты | Do not share contact details | ห้ามระบุข้อมูลติดต่อ | Rejected job-chat contact data only; addresses remain allowed. |
| negotiationsContinue | Переговоры продолжаются | Negotiations continue | การเจรจายังดำเนินต่อไป | Protected negotiation with expired publication and server-confirmed permission. |
| chatClosedByExpiry | Время истекло — чат закрыт | Time expired — chat closed | หมดเวลา — แชทปิดแล้ว | Server-confirmed close caused by publication expiry. |
| negotiationTimeExpired | Время истекло | Time expired | หมดเวลา | Countdown elapsed; not a claim of closed state before the server processes it. |

`published` is used with the server publication timestamp, not its deadline.
`closedChat` is retained for other closed states. `supportTitle` and F1
`title` are used for the compact support screen and sender name. The contact
basis is implicit; meaningful repayment and resolution bases remain visible.
The unread filter uses the existing global server count and existing badge
style. The first-unread jump label mirrors the established Admin label in
RU/EN/TH. Native-language review and physical layout verification remain
part of acceptance; the approved RU text is not silently rewritten.

## R70 — раздельные правила ролей

| Key | RU | EN | TH | Meaning |
|---|---|---|---|---|
| clientRules | Правила клиента | Client rules | กฎสำหรับลูกค้า | Глобальные правила только авторизованного клиента; общие правила остаются в отдельном блоке. |
| masterRules | Правила мастера | Master rules | กฎสำหรับช่าง | Глобальные правила только авторизованного мастера; прежнее название «Правила работы» заменено в навигации. |

`generalRules` остаётся названием общего блока для обеих ролей. Ролевые подписи не меняют содержимое опубликованных правил, их привязки, контекстную информацию услуги или серверные полномочия.
