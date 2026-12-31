import AuthenticationServices
import Capacitor

/// echo のサインイン（#1439）。OS のサインイン用の画面（ASWebAuthenticationSession）で発行元を開き、
/// gnosis-echo://auth/callback に戻ったところで閉じて、その URL を画面（account.mjs）へ返す。
/// 普通のブラウザ部品で開くと、戻るたびに「echo で開きますか」と聞かれるので、こちらを使う。
/// 開く先は発行元だけに絞る。Cookie を残さない（ephemeral）ので、OS の「サインインに使いますか」の確認も出ない。
@objc(EchoAuthPlugin)
public class EchoAuthPlugin: CAPPlugin, CAPBridgedPlugin, ASWebAuthenticationPresentationContextProviding {
    public let identifier = "EchoAuthPlugin"
    public let jsName = "EchoAuth"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "start", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "cancel", returnType: CAPPluginReturnPromise),
    ]
    private var session: ASWebAuthenticationSession?

    @objc func start(_ call: CAPPluginCall) {
        guard let text = call.getString("url"), let url = URL(string: text), url.scheme == "https", url.host == "clerk.gnosis-echo.com" else {
            call.reject("サインインの画面の URL が違います")
            return
        }
        DispatchQueue.main.async {
            self.session?.cancel()
            let session = ASWebAuthenticationSession(url: url, callbackURLScheme: "gnosis-echo") { callback, _ in
                self.session = nil
                if let callback { call.resolve(["url": callback.absoluteString]) } else { call.reject("サインインをやめました", "CANCELLED") }
            }
            session.presentationContextProvider = self
            session.prefersEphemeralWebBrowserSession = true
            self.session = session
            if !session.start() {
                self.session = nil
                call.reject("サインインの画面を開けませんでした")
            }
        }
    }

    @objc func cancel(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            self.session?.cancel()
            call.resolve()
        }
    }

    public func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
        bridge?.webView?.window ?? ASPresentationAnchor()
    }
}

/// アプリに入れた自前のプラグインを登録する画面
class EchoBridgeViewController: CAPBridgeViewController {
    override open func capacitorDidLoad() {
        bridge?.registerPluginInstance(EchoAuthPlugin())
        bridge?.registerPluginInstance(EchoKeysPlugin())
        bridge?.registerPluginInstance(EchoStorePlugin())
        bridge?.registerPluginInstance(EchoApprovePlugin())
        bridge?.registerPluginInstance(EchoPagePlugin())
        bridge?.registerPluginInstance(EchoLoopbackPlugin())
    }
}
