import Capacitor
import Foundation
import Security

/// この端末だけの鍵（32 バイト）を返す（#1439 の N2）。保管庫の中身の鍵をこれで包み、合言葉なしで開く。
/// キーチェーンに「この端末だけ・初回のロック解除の後から読める」で置く（iCloud キーチェーン・別の端末へのバックアップには載らない）。
/// アプリを消す・端末を初期化すると戻らない（ほかの認証アプリと同じ）。
@objc(EchoKeysPlugin)
public class EchoKeysPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "EchoKeysPlugin"
    public let jsName = "EchoKeys"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "key", returnType: CAPPluginReturnPromise),
    ]
    private let query: [String: Any] = [
        kSecClass as String: kSecClassGenericPassword,
        kSecAttrService as String: "com.gnosisecho.app.vault",
        kSecAttrAccount as String: "device",
    ]

    @objc func key(_ call: CAPPluginCall) {
        var read = query
        read[kSecReturnData as String] = true
        var item: CFTypeRef?
        let status = SecItemCopyMatching(read as CFDictionary, &item)
        if status == errSecSuccess, let data = item as? Data, data.count == 32 {
            call.resolve(["key": data.base64EncodedString()])
            return
        }
        guard status == errSecItemNotFound else {
            call.reject("端末の鍵を読めません（\(status)）")
            return
        }
        var bytes = [UInt8](repeating: 0, count: 32)
        guard SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes) == errSecSuccess else {
            call.reject("端末の鍵を作れません")
            return
        }
        var add = query
        add[kSecValueData as String] = Data(bytes)
        add[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        let added = SecItemAdd(add as CFDictionary, nil)
        guard added == errSecSuccess else {
            call.reject("端末の鍵を保存できません（\(added)）")
            return
        }
        call.resolve(["key": Data(bytes).base64EncodedString()])
    }
}

/// 保管庫とサインインした人を、その場でディスクに書く（#1439）。WKWebView の localStorage は書き込みが遅れ、
/// 直後にアプリが止められると消えるため。中身は保管庫が暗号化したものだけ。iCloud・パソコンへのバックアップには載せない。
@objc(EchoStorePlugin)
public class EchoStorePlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "EchoStorePlugin"
    public let jsName = "EchoStore"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "get", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "set", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "remove", returnType: CAPPluginReturnPromise),
    ]

    private func file(_ key: String) throws -> URL {
        guard key.range(of: "^[a-z0-9.]+$", options: .regularExpression) != nil else { throw CocoaError(.fileNoSuchFile) }
        var dir = try FileManager.default.url(for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
            .appendingPathComponent("echo-store", isDirectory: true)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try dir.setResourceValues(values)
        return dir.appendingPathComponent(key)
    }

    @objc func get(_ call: CAPPluginCall) {
        do {
            let url = try file(call.getString("key") ?? "")
            if let data = try? Data(contentsOf: url) { call.resolve(["value": String(decoding: data, as: UTF8.self)]) } else { call.resolve(["value": NSNull()]) }
        } catch { call.reject("読めません") }
    }

    @objc func set(_ call: CAPPluginCall) {
        guard let value = call.getString("value") else { call.reject("value が要ります"); return }
        do {
            try Data(value.utf8).write(to: try file(call.getString("key") ?? ""), options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
            call.resolve()
        } catch { call.reject("保存できません") }
    }

    @objc func remove(_ call: CAPPluginCall) {
        do {
            let url = try file(call.getString("key") ?? "")
            if FileManager.default.fileExists(atPath: url.path) { try FileManager.default.removeItem(at: url) }
            call.resolve()
        } catch { call.reject("消せません") }
    }
}
