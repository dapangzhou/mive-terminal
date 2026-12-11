
import Cocoa
import ApplicationServices

func attr(_ el: AXUIElement, _ name: String) -> AnyObject? {
    var v: CFTypeRef?
    if AXUIElementCopyAttributeValue(el, name as CFString, &v) == .success { return v }
    return nil
}
func children(_ el: AXUIElement) -> [AXUIElement] {
    (attr(el, kAXChildrenAttribute) as? [AXUIElement]) ?? []
}
var texts: [String] = []
func walk(_ el: AXUIElement, _ depth: Int) {
    if depth > 9 { return }
    if let r = attr(el, kAXRoleAttribute) as? String, r == "AXStaticText" {
        if let v = attr(el, kAXValueAttribute) {
            let s = "\(v)".trimmingCharacters(in: .whitespacesAndNewlines)
            if !s.isEmpty && s != "missing value" { texts.append(s) }
        }
    }
    for c in children(el) { walk(c, depth + 1) }
}
let apps = NSWorkspace.shared.runningApplications.filter { ($0.bundleIdentifier ?? "") == "cn.com.10jqka.macstockPro" }
guard let app = apps.first else { print("__NOT_RUNNING__"); exit(2) }
let axApp = AXUIElementCreateApplication(app.processIdentifier)
var winsRef: CFTypeRef?
AXUIElementCopyAttributeValue(axApp, kAXWindowsAttribute as CFString, &winsRef)
if let wins = winsRef as? [AXUIElement] {
    for w in wins { walk(w, 0) }
}
for t in texts { print(t) }
