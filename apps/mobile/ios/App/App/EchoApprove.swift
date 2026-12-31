import Capacitor
import Foundation
import LocalAuthentication
import Security

/// CI の承認の署名（#1440）。鍵は Secure Enclave の中で作り、取り出せない。使うたびに顔・指紋を求める（端末の暗証番号では使えない）。
/// 顔・指紋の登録が変わると鍵を作り直し、PC の echo で人が認め直すまで承認できない。
@objc(EchoApprovePlugin)
public class EchoApprovePlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "EchoApprovePlugin"
    public let jsName = "EchoApprove"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "key", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "sign", returnType: CAPPluginReturnPromise),
    ]
    private let tag = Data("com.gnosisecho.app.approve".utf8)
    private let enrolledKey = "echo.approve.enrolled"

    private var query: [String: Any] {
        [
            kSecClass as String: kSecClassKey,
            kSecAttrApplicationTag as String: tag,
            kSecAttrKeyType as String: kSecAttrKeyTypeECSECPrimeRandom,
        ]
    }

    /// 今の顔・指紋の登録の印。使えなければ nil
    private func enrolled() -> Data? {
        let context = LAContext()
        guard context.canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: nil) else { return nil }
        return context.evaluatedPolicyDomainState
    }

    private func find(_ context: LAContext? = nil) -> SecKey? {
        var read = query
        read[kSecReturnRef as String] = true
        if let context { read[kSecUseAuthenticationContext as String] = context }
        var item: CFTypeRef?
        guard SecItemCopyMatching(read as CFDictionary, &item) == errSecSuccess, let item else { return nil }
        return (item as! SecKey)
    }

    private func create(_ state: Data) -> SecKey? {
        SecItemDelete(query as CFDictionary)
        guard let access = SecAccessControlCreateWithFlags(nil, kSecAttrAccessibleWhenPasscodeSetThisDeviceOnly, [.privateKeyUsage, .biometryCurrentSet], nil) else { return nil }
        let attributes: [String: Any] = [
            kSecAttrKeyType as String: kSecAttrKeyTypeECSECPrimeRandom,
            kSecAttrKeySizeInBits as String: 256,
            kSecAttrTokenID as String: kSecAttrTokenIDSecureEnclave,
            kSecPrivateKeyAttrs as String: [
                kSecAttrIsPermanent as String: true,
                kSecAttrApplicationTag as String: tag,
                kSecAttrAccessControl as String: access,
            ] as [String: Any],
        ]
        guard let key = SecKeyCreateRandomKey(attributes as CFDictionary, nil) else { return nil }
        UserDefaults.standard.set(state, forKey: enrolledKey)
        return key
    }

    /// 公開鍵（非圧縮 65 バイト、base64url）。まだ無い・登録が変わったなら作る
    @objc func key(_ call: CAPPluginCall) {
        guard let state = enrolled() else { return call.reject("生体認証を使えません", "UNAVAILABLE") }
        let same = UserDefaults.standard.data(forKey: enrolledKey) == state
        guard let key = (same ? find() : nil) ?? create(state),
              let pub = SecKeyCopyPublicKey(key),
              let raw = SecKeyCopyExternalRepresentation(pub, nil) as Data?
        else { return call.reject("承認の鍵を作れません", "UNAVAILABLE") }
        call.resolve(["pub": base64url(raw)])
    }

    /// text に署名する（ECDSA P-256・SHA-256、DER の base64url）
    @objc func sign(_ call: CAPPluginCall) {
        guard let text = call.getString("text"), !text.isEmpty else { return call.reject("text が要ります") }
        guard let state = enrolled() else { return call.reject("生体認証を使えません", "UNAVAILABLE") }
        guard UserDefaults.standard.data(forKey: enrolledKey) == state else { return call.reject("登録が変わりました", "CHANGED") }
        let context = LAContext()
        context.localizedReason = call.getString("title") ?? "CI を承認"
        DispatchQueue.global(qos: .userInitiated).async {
            guard let key = self.find(context) else { return call.reject("承認の鍵がありません", "CHANGED") }
            var error: Unmanaged<CFError>?
            guard let sig = SecKeyCreateSignature(key, .ecdsaSignatureMessageX962SHA256, Data(text.utf8) as CFData, &error) as Data? else {
                let code = (error?.takeRetainedValue() as Error?).map { ($0 as NSError).code }
                let cancelled = [LAError.userCancel.rawValue, LAError.systemCancel.rawValue, LAError.appCancel.rawValue, Int(errSecUserCanceled)]
                return call.reject("署名できません", code.map(cancelled.contains) == true ? "CANCELLED" : "FAILED")
            }
            call.resolve(["sig": self.base64url(sig)])
        }
    }

    private func base64url(_ data: Data) -> String {
        data.base64EncodedString().replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
    }
}
