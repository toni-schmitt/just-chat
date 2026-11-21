```vbnet
# Gesture map — Sailfish OS 5.2.0.22

What each system gesture does on the Jolla Phone (2026), and where it is implemented.
File references point into `device-snapshots/5.2.0.22/files/usr/share/lipstick-jolla-home-qt5/`
unless stated otherwise; line numbers are only valid for this OS version.

All edge gestures are handled by the home screen process (`lipstick-jolla-home`). An app
can switch them off for its own window (`compositor.qml`, `systemGesturesDisabled`), and
they are off while a system dialog is on top.

## Edge swipes

| Start of the swipe | When | Result | Implemented in |
|---|---|---|---|
| Left or right edge | in an app | Peeks at Home; releasing past the threshold minimizes the app to Home. The app keeps running. | `compositor.qml:955` |
| Left edge | in an app, *Quick Events access* on | Goes to Events (the notification list) instead of Home | `compositor.qml:975` |
| Long, fast left/right swipe (≥ 30 mm within 500 ms) | in an app, experimental key on | Switches to the previously used app | `compositor.qml:964`, `compositor.qml:999` |
| Top edge, middle | anywhere while unlocked | Opens the Top Menu (quick toggles, ambiences, lock/power) | `compositor.qml:1426` |
| Top edge, outer strip at either corner | in an app | Closes the app | `compositor.qml:1082`, `layers/StackLayer.qml:42` |
| Bottom edge | Home, in an app, lock screen | Opens the app grid | `compositor.qml:1344` |
| Bottom edge | lock screen, *Quick access to Camera* on | Opens the Camera | `compositor.qml:1211` |

The top-corner strip is `max(10 mm, Theme.itemSizeMedium)` wide on each side
(`compositor.qml:1087`). While an app is open, the Top Menu ignores swipes that start inside
that strip (`topRejectMargin`, `compositor.qml:1435`), which is why the same downward swipe
either closes the app or opens the Top Menu depending on where along the top edge it starts.
On Home there is no app to close, so the whole top edge opens the Top Menu.

## Not a system gesture: the pulley menu

Pulling the page down from the middle of the screen opens the app's own pulley menu. It is
part of each app (Sailfish Silica `PullDownMenu`), so its contents differ between apps and
pages. The home screen does not handle it.

## Settings that already change gestures

In the Settings app, under System → Gestures (`/usr/share/jolla-settings/pages/gestures/gestures.qml`):

- **Quick Events access** — left edge swipe opens Events instead of Home.
  dconf `/desktop/lipstick-jolla-home/left_peek_to_events` (unset, so off, on this phone).
- **Quick access to Camera** — bottom edge swipe on the lock screen opens the Camera.
  dconf `/desktop/lipstick-jolla-home/lock_screen_camera`.

Not shown in Settings, read by the home screen (`compositor.qml:228-355`):

| dconf key | Type | Effect |
|---|---|---|
| `/desktop/sailfish/experimental/quickAppToggleGesture` | bool | Enables the long-swipe app toggle above |
| `/desktop/lipstick-jolla-home/peekfilter/boundaryWidth` | int, px | Width of the left/right edge zone (60 on this phone) |
| `/desktop/lipstick-jolla-home/peekfilter/boundaryHeight` | int, px | Height of the top/bottom edge zone |
| `/desktop/lipstick-jolla-home/peekfilter/pressDelay` | int, ms | Press-and-hold delay before an edge gesture starts (default 400) |
| `/desktop/sailfish/experimental/topmenu_shutdown_reboot_visible` | bool | Shows shutdown/reboot in the Top Menu |
| `/desktop/sailfish/experimental/topmenu_always_show_lockbutton` | bool | Always shows the lock button in the Top Menu |

## Notification banners

How long a banner stays on screen is fixed in `notifications/NotificationPreview.qml` and
cannot be changed through settings:

- 5 s by default (`:627`).
- If the app asks for a timeout, it is clamped to 1–5 s (`:625`).
- A banner that replaces one still on screen gets 3 s (`:602`).
- Text too long to fit scrolls, and the banner is force-hidden after 7 s, followed by a
  further 3 s (`:559`).

The dconf key `/desktop/lipstick-jolla-home/allow_permanent_notification_preview` keeps a
banner up indefinitely, but only for notifications that explicitly ask never to expire
(`expireTimeout == 0`), which few apps do (`usr/lib64/qt5/qml/Sailfish/Lipstick/Notifications.qml:31`).
```





Make this more interactive and visual so it is easier to understand and read
