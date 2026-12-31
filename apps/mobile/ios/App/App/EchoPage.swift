import Capacitor
import UIKit
import WebKit

/// 確かめるページを、echo の画面とは別の WebView で開いて操作する。使うのは page.mjs だけ（Android は EchoPagePlugin.java で同じ形）。
/// ページからは echo の画面・保管庫・プラグインに触れない（ブリッジを付けない。ログインの置き場も分ける）。
/// 読み取りのスクリプトはページと別の世界で動かすので、ページの側から書き換えられない。
@objc(EchoPagePlugin)
public class EchoPagePlugin: CAPPlugin, CAPBridgedPlugin, WKNavigationDelegate, WKUIDelegate {
    public let identifier = "EchoPagePlugin"
    public let jsName = "EchoPage"
    public let pluginMethods: [CAPPluginMethod] = ["open", "load", "place", "eval", "state", "back", "shot", "answer", "close"].map {
        CAPPluginMethod(name: $0, returnType: CAPPluginReturnPromise)
    }
    private static let store = UUID(uuidString: "6E0C40A1-2F00-4000-8000-000000000001")!
    private let world = WKContentWorld.world(name: "echo")
    private var page: WKWebView?
    private var blockList: [(domain: String, paths: [String])] = []
    private var blocked: String?
    private var failure: String?
    private var dialogs: [[String: String]] = []
    private var yes = false

    // MARK: 開く・置く・閉じる

    @objc func open(_ call: CAPPluginCall) {
        guard let url = target(call), let rect = rect(call), let list = call.getArray("blocked") as? [[String: Any]] else { return call.reject("url・frame・blocked が要ります") }
        DispatchQueue.main.async {
            guard let host = self.bridge?.viewController?.view else { return call.reject("画面がありません") }
            self.remove()
            self.blockList = list.compactMap { item in (item["domain"] as? String).map { ($0, item["paths"] as? [String] ?? []) } }
            let config = WKWebViewConfiguration()
            // iOS 16 は置き場を分けられない（echo の画面とは origin が違うので、中身は混ざらない）
            if #available(iOS 17.0, *) { config.websiteDataStore = WKWebsiteDataStore(forIdentifier: Self.store) }
            config.applicationNameForUserAgent = "Mobile/15E148 gnosis-echo"
            config.preferences.javaScriptCanOpenWindowsAutomatically = true
            config.allowsInlineMediaPlayback = true
            let page = WKWebView(frame: rect, configuration: config)
            page.navigationDelegate = self
            page.uiDelegate = self
            page.allowsBackForwardNavigationGestures = true
            host.addSubview(page)
            self.page = page
            page.load(URLRequest(url: url))
            call.resolve()
        }
    }

    @objc func load(_ call: CAPPluginCall) {
        guard let url = target(call) else { return call.reject("url が要ります") }
        with(call) { $0.load(URLRequest(url: url)); call.resolve() }
    }

    @objc func place(_ call: CAPPluginCall) {
        guard let rect = rect(call) else { return call.reject("frame が要ります") }
        with(call) { $0.frame = rect; call.resolve() }
    }

    @objc func close(_ call: CAPPluginCall) {
        DispatchQueue.main.async { self.remove(); call.resolve() }
    }

    private func remove() {
        page?.stopLoading()
        page?.navigationDelegate = nil
        page?.uiDelegate = nil
        page?.removeFromSuperview()
        page = nil
        blocked = nil
        failure = nil
        dialogs = []
        yes = false
    }

    // MARK: 読む・動かす・撮る

    @objc func eval(_ call: CAPPluginCall) {
        guard let script = call.getString("script") else { return call.reject("script が要ります") }
        with(call) { page in
            page.evaluateJavaScript(script, in: nil, in: self.world) { result in
                switch result {
                case .success(let value): call.resolve(["value": value as? String ?? NSNull()])
                case .failure(let error): call.reject((error as NSError).userInfo["WKJavaScriptExceptionMessage"] as? String ?? error.localizedDescription)
                }
            }
        }
    }

    @objc func state(_ call: CAPPluginCall) {
        with(call) { page in
            var out: [String: Any] = ["url": page.url?.absoluteString ?? "", "title": page.title ?? "", "loading": page.isLoading]
            if call.getBool("take") == true {
                if let blocked = self.blocked { out["blocked"] = blocked }
                if let failure = self.failure { out["error"] = failure }
                out["dialogs"] = self.dialogs
                self.blocked = nil
                self.failure = nil
                self.dialogs = []
            }
            call.resolve(out)
        }
    }

    @objc func back(_ call: CAPPluginCall) {
        with(call) { call.resolve(["moved": $0.goBack() != nil]) }
    }

    @objc func shot(_ call: CAPPluginCall) {
        with(call) { page in
            let config = WKSnapshotConfiguration()
            // 幅は点の数。画面の倍率を掛けた大きさで返るので割る
            config.snapshotWidth = NSNumber(value: Double(call.getInt("width") ?? 780) / Double(page.window?.screen.scale ?? 3))
            page.takeSnapshot(with: config) { image, error in
                guard let image, let data = image.jpegData(compressionQuality: 0.7) else { return call.reject(error?.localizedDescription ?? "撮れません") }
                call.resolve(["data": data.base64EncodedString(), "width": Int(image.size.width * image.scale), "height": Int(image.size.height * image.scale)])
            }
        }
    }

    @objc func answer(_ call: CAPPluginCall) {
        DispatchQueue.main.async { self.yes = call.getBool("yes") ?? false; call.resolve() }
    }

    private func with(_ call: CAPPluginCall, _ body: @escaping (WKWebView) -> Void) {
        DispatchQueue.main.async { if let page = self.page { body(page) } else { call.reject("ページを開いていません") } }
    }

    private func target(_ call: CAPPluginCall) -> URL? {
        guard let url = call.getString("url").flatMap(URL.init(string:)), ["http", "https"].contains(url.scheme?.lowercased()) else { return nil }
        return url
    }

    private func rect(_ call: CAPPluginCall) -> CGRect? {
        guard let f = call.getObject("frame"), let x = f["x"] as? NSNumber, let y = f["y"] as? NSNumber, let w = f["width"] as? NSNumber, let h = f["height"] as? NSNumber else { return nil }
        return CGRect(x: x.doubleValue, y: y.doubleValue, width: w.doubleValue, height: h.doubleValue)
    }

    // MARK: 移る先を調べる（リンク・転送・埋め込みのどれも、移る前にここを通る）

    private func stops(_ url: URL) -> Bool {
        guard var host = url.host?.lowercased() else { return false }
        while host.hasSuffix(".") { host.removeLast() }
        let path = url.path(percentEncoded: true)
        return blockList.contains { (host == $0.domain || host.hasSuffix("." + $0.domain)) && ($0.paths.isEmpty || $0.paths.contains { path.hasPrefix($0) }) }
    }

    public func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let url = action.request.url else { return decisionHandler(.cancel) }
        // ほかのアプリ（電話・メール・ストアなど）は開かない
        guard ["http", "https", "about", "blob", "data"].contains(url.scheme?.lowercased() ?? "") else {
            failure = "\(url.scheme ?? "") のリンクは開けません"
            return decisionHandler(.cancel)
        }
        if stops(url) {
            blocked = url.absoluteString
            return decisionHandler(.cancel)
        }
        decisionHandler(action.shouldPerformDownload ? .cancel : .allow)
    }

    public func webView(_ webView: WKWebView, decidePolicyFor response: WKNavigationResponse, decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void) {
        if response.canShowMIMEType { return decisionHandler(.allow) }
        failure = "ファイルのダウンロードはできません"
        decisionHandler(.cancel)
    }

    public func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) { failed(error) }
    public func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) { failed(error) }

    private func failed(_ error: Error) {
        let e = error as NSError
        // 途中で別のページへ移った・こちらで止めた、は失敗ではない
        if e.domain == NSURLErrorDomain && e.code == NSURLErrorCancelled || e.domain == "WebKitErrorDomain" && e.code == 102 { return }
        failure = e.localizedDescription
    }

    public func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { failure = "ページが落ちました" }

    // MARK: 別の窓・確認・カメラ

    /// 別の窓は作らず、同じ所で開く
    public func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        if action.targetFrame?.isMainFrame != true { webView.load(action.request) }
        return nil
    }

    public func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping () -> Void) {
        dialogs.append(["type": "alert", "text": message])
        completionHandler()
    }

    public func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
        dialogs.append(["type": "confirm", "text": message])
        completionHandler(yes)
    }

    public func webView(_ webView: WKWebView, runJavaScriptTextInputPanelWithPrompt prompt: String, defaultText: String?, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (String?) -> Void) {
        dialogs.append(["type": "prompt", "text": prompt])
        completionHandler(yes ? defaultText : nil)
    }

    public func webView(_ webView: WKWebView, requestMediaCapturePermissionFor origin: WKSecurityOrigin, initiatedByFrame frame: WKFrameInfo, type: WKMediaCaptureType, decisionHandler: @escaping (WKPermissionDecision) -> Void) {
        decisionHandler(.deny)
    }
}
