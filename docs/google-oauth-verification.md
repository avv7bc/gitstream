# Google verification for GitStream

## Resolve the website ownership issue

1. Use the same Google account for the OAuth project and [Search Console](https://search.google.com/search-console/settings?resource_id=https%3A%2F%2Favv7bc.github.io%2Fgitstream%2F). Confirm that it is a verified owner of the exact [home page](https://avv7bc.github.io/gitstream/) listed under **Branding**. Keep the verification tag on the public page.
2. Google asks you to wait 24 hours after verifying ownership. In [Branding](https://console.cloud.google.com/auth/branding?project=gitstream-518609), select **View issues → I have fixed the issues → Proceed** to request a new check.
3. Once Google approves the branding, publish it. Check [Verification Center](https://console.cloud.google.com/auth/verification?project=gitstream-518609) for the separate data access review.

## Prepare the Gmail access request

Under [Data Access](https://console.cloud.google.com/auth/scopes?project=gitstream-518609), check that the requested scopes match the app. Select the email client use case. Adapt the following text for **How will the scopes be used?**

> GitStream is a desktop email client. Users connect their Gmail mailbox to read and search messages, download attachments, update read and starred flags, move messages between folders, delete messages from Trash, and compose and send email. GitStream connects directly to Gmail over IMAP and SMTP using OAuth 2.0. Both protocols require https://mail.google.com/ for individual Gmail accounts. Narrower Gmail REST API scopes cannot authenticate these connections. GitStream uses openid and email to identify the verified address and prevent connecting a different account by mistake. Mail is cached locally and refresh tokens are stored in the operating system credential store. No GitStream server receives messages or tokens.

## Record the demo

Use a test mailbox with sample messages and an address you control. Show each OAuth client assigned to the project. Set the Google consent screen to English. Keep passwords, client secrets, authorization codes and tokens out of the recording.

1. Show GitStream’s public home page and privacy policy. In the desktop app choose **Sources → + → Add Mail Account → Gmail → Next → Sign in with Google**.
2. Show the Google account chooser, the unverified app warning if displayed, and the complete consent screen. Show the app name, client ID and requested permissions. Explain that Google identifies the mailbox and grants access for IMAP and SMTP.
3. Show GitStream resuming automatically, the verified address and the IMAP and SMTP checks. Finish adding the mailbox.
4. Open a sample message, download a test attachment, star the message and move it to a folder. Send a test reply to an address you control. Demonstrate deletion using only a disposable test message.
5. Show **Remove Account** and explain that it removes the local cache and credentials. Show where users can revoke access in [Google Account connections](https://myaccount.google.com/connections).

Upload the recording as an unlisted YouTube video accessible to reviewers. Add the link under **Data Access**, save the details and use **Verification Center → Prepare for verification** to review and submit the request.

Google documents the [IMAP and SMTP scope requirement](https://developers.google.com/workspace/gmail/imap/xoauth2-protocol) and [restricted scope verification process](https://developers.google.com/identity/protocols/oauth2/production-readiness/restricted-scope-verification).
