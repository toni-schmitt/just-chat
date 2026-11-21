# UI text

Use the Humanizer skill whenever you write or revise text shown in the app. Keep it short and use everyday language. Read it from the perspective of someone seeing only that screen. If they need to act, name the action they can take there. Keep wording that already works.

# Unified Chat regression checks

Use the recording and redacted provider markup to reproduce the reported failure. Include the transitions visible in the recording in the fixture.

For changes to shared chat controls, run the same placement and lifecycle assertions for every provider. Check that the logo and timer appear once above the composer, advance during a reply, and hide when it finishes. Check provider-specific controls separately.

Run the packaged app in a hidden, fresh private conversation for the affected provider. Exercise the reported flow through the app controls, including generation, the finished reply, opening the actual result, interacting with it, and returning to chat. A file card must open a rendered preview. An inline widget must respond in the conversation. A result type the provider didn't return remains unverified on the live run.

Have the reviewer check the new test evidence against the reported symptoms. Report exactly which flows passed and which couldn't be exercised.
