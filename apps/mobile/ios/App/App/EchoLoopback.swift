import Capacitor
import Foundation
import Network
import UIKit

/// ChatGPT のログインの戻りを受け取る口。OpenAI が認める戻り先は端末自身（127.0.0.1）だけなので、ログインの間だけ開ける。
/// 端末の中からだけ届く。state が合わない戻りは捨て、合うものを 1 度だけ画面（chatgpt.mjs）へ渡して閉じる。
@objc(EchoLoopbackPlugin)
public class EchoLoopbackPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "EchoLoopbackPlugin"
    public let jsName = "EchoLoopback"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "start", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "stop", returnType: CAPPluginReturnPromise),
    ]
    private let queue = DispatchQueue(label: "echo.loopback")
    private var listener: NWListener?
    private var port: NWEndpoint.Port?
    private var state = ""
    private var page = ""

    override public func load() {
        // ログインの途中で別のアプリへ行くと、口が止まることがある。戻ったら同じ番号で開け直す
        NotificationCenter.default.addObserver(self, selector: #selector(resume), name: UIApplication.willEnterForegroundNotification, object: nil)
    }

    @objc func start(_ call: CAPPluginCall) {
        guard let state = call.getString("state"), !state.isEmpty, let port = call.getInt("port"), let first = NWEndpoint.Port(rawValue: UInt16(clamping: port)) else { return call.reject("state と port が要ります") }
        let page = call.getString("page") ?? ""
        queue.async {
            self.close()
            self.state = state
            self.page = page
            self.open(first) { opened in
                if let opened { return call.resolve(["port": Int(opened.rawValue)]) }
                // 使われていれば空いている番号にする（変えてよいのは番号だけ）
                self.open(.any) { opened in
                    if let opened { call.resolve(["port": Int(opened.rawValue)]) } else { call.reject("ログインの戻りを受け取る口を開けません") }
                }
            }
        }
    }

    @objc func stop(_ call: CAPPluginCall) {
        queue.async {
            self.close()
            call.resolve()
        }
    }

    @objc private func resume() {
        queue.async {
            guard let port = self.port, let old = self.listener else { return }
            // 閉じ終えてから開ける（同じ番号を使うため）
            old.stateUpdateHandler = { state in
                guard case .cancelled = state, self.listener === old else { return }
                self.open(port) { _ in }
            }
            old.cancel()
        }
    }

    private func close() {
        listener?.stateUpdateHandler = nil
        listener?.cancel()
        listener = nil
        port = nil
        state = ""
    }

    private func open(_ at: NWEndpoint.Port, _ done: @escaping (NWEndpoint.Port?) -> Void) {
        let parameters = NWParameters.tcp
        parameters.requiredLocalEndpoint = .hostPort(host: "127.0.0.1", port: at)
        parameters.allowLocalEndpointReuse = true
        guard let made = try? NWListener(using: parameters) else { return done(nil) }
        var answered = false
        made.stateUpdateHandler = { state in
            guard !answered else { return }
            switch state {
            case .ready:
                answered = true
                self.port = made.port
                done(made.port)
            case .failed, .waiting:
                answered = true
                made.cancel()
                done(nil)
            default: break
            }
        }
        made.newConnectionHandler = { connection in
            connection.start(queue: self.queue)
            self.queue.asyncAfter(deadline: .now() + 10) { connection.cancel() }
            self.read(connection, Data())
        }
        listener = made
        made.start(queue: queue)
    }

    private func read(_ connection: NWConnection, _ before: Data) {
        connection.receive(minimumIncompleteLength: 1, maximumLength: 16384) { data, _, end, error in
            let all = before + (data ?? Data())
            if let line = all.range(of: Data("\r\n".utf8)) {
                self.answer(connection, String(decoding: all[..<line.lowerBound], as: UTF8.self))
            } else if error != nil || end || all.count > 16384 {
                connection.cancel()
            } else {
                self.read(connection, all)
            }
        }
    }

    private func answer(_ connection: NWConnection, _ line: String) {
        let parts = line.split(separator: " ")
        guard parts.count == 3, parts[0] == "GET", let url = URLComponents(string: "http://127.0.0.1" + parts[1]), url.path == "/auth/callback" else { return send(connection, "404 Not Found", "") }
        guard !state.isEmpty, url.queryItems?.first(where: { $0.name == "state" })?.value == state else { return send(connection, "400 Bad Request", "") }
        // 受け取るのは 1 度だけ
        state = ""
        send(connection, "200 OK", page)
        notifyListeners("callback", data: ["query": url.percentEncodedQuery ?? ""], retainUntilConsumed: true)
    }

    private func send(_ connection: NWConnection, _ status: String, _ body: String) {
        let head = "HTTP/1.1 \(status)\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: \(body.utf8.count)\r\nCache-Control: no-store\r\nReferrer-Policy: no-referrer\r\nConnection: close\r\n\r\n"
        connection.send(content: Data((head + body).utf8), contentContext: .finalMessage, isComplete: true, completion: .contentProcessed { _ in connection.cancel() })
    }
}
