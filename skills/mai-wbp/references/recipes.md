# Recipes

Each recipe reads first and asks before anything reaches a customer.

## Chats waiting for an answer

    mai-wbp conversations list --status OPEN --all
    mai-wbp conversations list --status PENDING --all

OPEN and PENDING are both active (PENDING: a teammate marked the chat as waiting); RESOLVED and CLOSED are done.
The customer is waiting when `lastInboundAt` is set and equals `lastMessageAt`: they wrote last. Lists come
newest activity first. Read the latest messages with `mai-wbp conversations list-messages <id> --limit 10`
(newest first). A message with a non-null `reply` is a button or list tap: `reply.id` and `reply.title`
say which option the customer chose.

## Answer a customer

1. Find the chat: `mai-wbp conversations list --phone 919876543210`.
2. If `replyWindow.open` is true, draft the reply, show it to the user, then:
   `mai-wbp conversations send-reply <id> -d text="..." --yes` after they approve.
3. If the window is closed, a free-form reply fails with WINDOW_CLOSED. Pick an approved template
   (`mai-wbp templates list`) and follow "Send a template" below.

To send a file: `mai-wbp media upload --file ./invoice.pdf`, then `send-reply <id> -d mediaId=<id>`.

## Send a template

    mai-wbp templates list --table          # names and languages
    mai-wbp templates list --name order_update   # one template by exact name, with its requires
    mai-wbp templates get <templateId>      # any status; a rejected one carries Meta's reason
    mai-wbp messages send-template --json '{"phoneNumber":"919876543210","templateName":"order_update","variables":{"param_1":{"contactField":"name","fallback":"there"},"param_2":{"value":"4521"}}}' --dry-run

Fill what the template's `requires` lists, and ask the user for each one; never guess:

- `requires.headerMedia` (an image, video or document header): `headerMediaUrl`, an https link to the file.
  If the user gives a local file instead, upload it first with `mai-wbp media upload --file ./diwali.jpg`
  and use the `url` it returns. To use a file already in their library, list it with
  `mai-wbp media list --search diwali` and let the user pick; never pick one yourself.
  `mai-wbp media import -d url=https://...` copies a link into the library.
- Each key in `requires.variables`: `{"value": "..."}` for the same text for everyone, or
  `{"contactField": "name", "fallback": "there"}` for each person's own value. A contact field always needs a
  fallback. Fields: name, phoneNumber, email, language, timezone, source, or `customField.<key>`.

The dry run checks all of it (MISSING_VARIABLES lists what is missing in `details.missing`) and returns the final
text, the header file and the estimated cost. Show it, and after a yes rerun with `--yes` instead of `--dry-run`.
Check delivery later with `mai-wbp messages get <messageId>`.

## Create a template

    mai-wbp schema templates create          # every field, with examples
    mai-wbp templates create --json '{"name":"order_update","category":"UTILITY","language":"en","componentData":[{"type":"BODY","text":"Hi {{1}}, your order of {{2}} is on its way.","example":{"body_text":[["Asha","Silk saree"]]}}]}' --dry-run

Agree the name (lowercase letters, digits, underscores), category, language and every word with the user first.
Every variable needs a sample in `example`. For an image, video or document header, upload the file
(`mai-wbp media upload --file ./diwali.jpg`) or let the user pick one from `mai-wbp media list`, and put its `url`
in the HEADER as `mediaUrl`. Show the dry run, and after a yes rerun with `--yes`. The template goes to Meta and
comes back PENDING; `mai-wbp templates get <id>` shows APPROVED or REJECTED (with Meta's reason) later.
TEMPLATE_INVALID or META_REJECTED keep nothing: fix what the message says and create it again.

## Broadcast to a group

1. Pick who with a filter, the web campaign page's own: tag names, custom field conditions, orders, dates.
   Custom field values match exactly, so first list them and include every spelling the user means:

       mai-wbp contacts list-fields
       mai-wbp contacts list-field-values city --search surendra
       mai-wbp contacts search --json '{"filter":{"fields":[{"key":"city","op":"any","values":["SURENDRANAGAR","SURENDRANAGR"]}]}}'

   `pagination.total` is how many a campaign with that filter reaches (opted-out and blocked contacts are left out).
2. Fill the template's needs as in "Send a template" above, then preview with the same filter:
   `mai-wbp broadcasts create --json '{"templateName":"diwali_sale","audience":{"filter":{"tags":{"names":["vip"]}}},"headerMediaUrl":"https://cdn.shop.in/diwali.jpg","variables":{"param_1":{"contactField":"name","fallback":"there"},"param_2":{"value":"20%"}}}' --dry-run`.
   Tag names match in any case; a name that matches no tag fails with TAG_NOT_FOUND. Instead of `audience` you can
   send `recipients` (a list of `{ "phoneNumber": "..." }`). `mai-wbp schema broadcasts create` lists every field,
   including `scheduledAt`.
3. Show the recipient count, the first recipient's message, the header file and the estimated cost. Send with
   `--yes` only after a yes.
4. Follow progress: `mai-wbp broadcasts get <id>`.

## Move or change a scheduled broadcast

Edit it; never delete and create it again (its contacts would be worked out afresh). Only the fields you send change:

    mai-wbp broadcasts update <id> -d scheduledAt=2026-12-24T10:30:00+05:30 --dry-run
    mai-wbp broadcasts update <id> --json '{"audience":{"filter":{"fields":[{"key":"city","op":"any","values":["BOTAD"]}]}}}' --dry-run

`audience` (or `recipients`) replaces all its contacts: the dry run shows how many are added and removed. The time needs
an offset. `headerMediaUrl`, `variables`, `name` and `resendHeldBack` can change too, the template can't. Show the dry
run, then rerun with `--yes` only after a yes. Only a SCHEDULED one can be edited.

## Add or update contacts

    mai-wbp contacts create -d phoneNumber=919876543210 -d name="Asha Patel" -d tags:='["vip"]'
    mai-wbp contacts update <id> -d tags:='["vip","repeat"]'

CONTACT_EXISTS means the number is already saved: find it with `mai-wbp contacts list --search 9876543210`
and update it. For many contacts use `contacts bulk-create --json @contacts.json`.

## A customer unsubscribed somewhere else

When a customer unsubscribes in a CRM, store or email tool, stop WhatsApp marketing too:

    mai-wbp contacts list --search 9876543210
    mai-wbp contacts opt-out <contactId> -d reason="Unsubscribed in our CRM"

Campaigns, follow-ups and template sends then leave the number out, even if the contact is deleted and
added again. `contacts opt-in` reverses it and asks for confirmation: use it only when the customer asked
to hear from you again, and say so in `reason`.

## Hand a chat to a teammate or close it

    mai-wbp account list-team
    mai-wbp conversations update <id> -d assignedToId=<teammateId>
    mai-wbp conversations update <id> -d status=RESOLVED

## Webhook not receiving events

    mai-wbp webhooks list
    mai-wbp webhooks list-deliveries <id> --status failed
    mai-wbp webhooks get-delivery <id> <deliveryId>

The delivery shows each attempt's status code and error. Fix the receiver, then
`mai-wbp webhooks resend-delivery <id> <deliveryId>` or `mai-wbp webhooks test <id>`.
A webhook turned off after repeated failures needs `mai-wbp webhooks update <id> -d active:=true`.
