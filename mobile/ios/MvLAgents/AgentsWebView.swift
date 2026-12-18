import ObjectiveC
import UIKit
import WebKit

/// A WKWebView without the keyboard's input accessory bar (the ^ ∨ ✓ bar above the keyboard on
/// iPhone), which web pages can't turn off. WebKit's content view (WKContentView, private) is the
/// view that becomes first responder for page inputs; it gets a subclass made at run time whose
/// `inputAccessoryView` is nil. Nothing else changes, and nothing is exposed to the page.
final class AgentsWebView: WKWebView {
    private static var subclasses: [String: AnyClass] = [:]

    func hideInputAccessory() {
        guard let content = scrollView.subviews.first(where: { String(describing: type(of: $0)).hasPrefix("WKContent") }) else { return }
        let base: AnyClass = type(of: content)
        let baseName = NSStringFromClass(base)
        if baseName.hasSuffix("_MvLNoAccessory") { return }
        let name = baseName + "_MvLNoAccessory"
        var cls: AnyClass? = Self.subclasses[name] ?? NSClassFromString(name)
        if cls == nil, let made = objc_allocateClassPair(base, name, 0) {
            let block: @convention(block) (AnyObject) -> UIView? = { _ in nil }
            let selector = #selector(getter: UIResponder.inputAccessoryView)
            if let method = class_getInstanceMethod(UIView.self, selector) {
                class_addMethod(made, selector, imp_implementationWithBlock(block), method_getTypeEncoding(method))
            }
            objc_registerClassPair(made)
            cls = made
        }
        if let cls {
            Self.subclasses[name] = cls
            _ = object_setClass(content, cls)
        }
    }
}
