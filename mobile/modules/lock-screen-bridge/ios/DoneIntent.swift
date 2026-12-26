import ActivityKit
import AppIntents
import Foundation
import WidgetKit

// The lock-screen Done button (Lock Screen Done). The same Done as the
// Focus View's: the server completes whatever task the face shows and, when
// it leaves, flows to the next Top Task with its timer running — or carries
// on as Between Time when there's none. Like PauseResumeIntent it is a
// LiveActivityIntent, so perform() runs in the APP process, and it must be
// compiled into BOTH the app and the extension: an identical copy lives in
// modules/lock-screen-bridge/ios — keep the two files byte-identical.
//
// UX: the tap dims the buttons (`pending`) and keeps the face until the
// server answers, since only the server knows which task comes next; the
// answer replaces the face in place (or ends the activity when nothing is
// left). A failure clears `pending` so the user can retry. The button is
// only drawn while the timer runs (no completing blind from a pocket).
@available(iOS 17.0, *)
struct DoneIntent: LiveActivityIntent {
  static var title: LocalizedStringResource = "Mark the task done"
  static var isDiscoverable: Bool = false

  init() {}

  func perform() async throws -> some IntentResult {
    let defaults = UserDefaults(suiteName: "group.com.maxlascombe.dothisnow")
    guard
      let base = defaults?.string(forKey: "apiBaseUrl"),
      let token = defaults?.string(forKey: "deviceToken"),
      let url = URL(string: base + "/api/lockscreen/done")
    else {
      return .result()
    }

    let snapshot = Activity<LockScreenTimerAttributes>.activities.first?
      .content.state
    if var dimmed = snapshot {
      dimmed.pending = true
      await applyToAll(dimmed)
    }

    do {
      var req = URLRequest(url: url)
      req.httpMethod = "POST"
      req.setValue("application/json", forHTTPHeaderField: "Content-Type")
      req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
      // Minutes west of UTC, matching JS getTimezoneOffset() — so the
      // completion credits the right local day.
      let tzOffsetMin = -TimeZone.current.secondsFromGMT() / 60
      req.setValue(String(tzOffsetMin), forHTTPHeaderField: "X-Tz-Offset")
      req.httpBody = Data("{}".utf8)

      let (data, _) = try await URLSession.shared.data(for: req)

      struct Response: Decodable {
        let state: LockScreenTimerAttributes.ContentState?
      }
      guard
        let response = try? JSONDecoder().decode(Response.self, from: data)
      else {
        await revert(to: snapshot)
        return .result()
      }

      // Update one activity in place with the next face; end any extras,
      // or all of them when nothing is left to show.
      var kept: Activity<LockScreenTimerAttributes>?
      for activity in Activity<LockScreenTimerAttributes>.activities {
        if let state = response.state, kept == nil {
          kept = activity
          await activity.update(ActivityContent(state: state, staleDate: nil))
        } else {
          await activity.end(nil, dismissalPolicy: .immediate)
        }
      }
      // A completion moves today's progress: refresh the progress widget.
      // Literal kind: PROGRESS_WIDGET_KIND lives in the extension target
      // only, and this file compiles into both.
      WidgetCenter.shared.reloadTimelines(ofKind: "LockScreenProgress")

      // Re-register the survivor's push token so server pushes land on the
      // activity that's actually still on the lock screen.
      if let kept, let pushToken = kept.pushToken {
        let hexToken = pushToken.map { String(format: "%02x", $0) }.joined()
        var reg = URLRequest(
          url: URL(string: base + "/api/lockscreen/push-token")!)
        reg.httpMethod = "POST"
        reg.setValue("application/json", forHTTPHeaderField: "Content-Type")
        reg.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        reg.httpBody = try? JSONSerialization.data(withJSONObject: [
          "kind": "update",
          "token": hexToken,
        ])
        _ = try? await URLSession.shared.data(for: reg)
      }
    } catch {
      await revert(to: snapshot)
    }
    return .result()
  }

  private func applyToAll(
    _ state: LockScreenTimerAttributes.ContentState
  ) async {
    for activity in Activity<LockScreenTimerAttributes>.activities {
      await activity.update(ActivityContent(state: state, staleDate: nil))
    }
  }

  private func revert(
    to snapshot: LockScreenTimerAttributes.ContentState?
  ) async {
    guard var state = snapshot else { return }
    state.pending = nil
    await applyToAll(state)
  }
}
