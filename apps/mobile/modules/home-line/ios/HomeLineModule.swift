import CryptoKit
import ExpoModulesCore
import Foundation
import Network
import Security

/// See `src/phone/home.ts`. The bytes are made and read there, so that both systems do the same and a test can look at it.
public class HomeLineModule: Module {
  public func definition() -> ModuleDefinition {
    Name("HomeLine")

    AsyncFunction("exchange") { (host: String, port: Int, key: String, request: Data, connectMs: Double, waitMs: Double, promise: Promise) in
      guard let address = IPv4Address(host), let port = NWEndpoint.Port(rawValue: UInt16(clamping: port)) else {
        promise.reject("ERR_UNSENT", "Not an address")
        return
      }
      Exchange(to: .hostPort(host: .ipv4(address), port: port), key: key, request: request, connect: connectMs / 1000, wait: waitMs / 1000, promise: promise).start()
    }

    AsyncFunction("networks") { () -> [[String: Any]] in
      var all: [[String: Any]] = [], first: UnsafeMutablePointer<ifaddrs>?
      guard getifaddrs(&first) == 0 else { return all }
      defer { freeifaddrs(first) }
      for one in sequence(first: first, next: { $0?.pointee.ifa_next }) {
        guard let one = one?.pointee, let address = one.ifa_addr, address.pointee.sa_family == UInt8(AF_INET), let mask = one.ifa_netmask else { continue }
        // Wi-Fi and a cable. Not the mobile network and no VPN.
        guard String(cString: one.ifa_name).hasPrefix("en"), Int32(one.ifa_flags) & (IFF_UP | IFF_RUNNING) == IFF_UP | IFF_RUNNING else { continue }
        let bits = { (from: UnsafeMutablePointer<sockaddr>) in UInt32(bigEndian: from.withMemoryRebound(to: sockaddr_in.self, capacity: 1) { $0.pointee.sin_addr.s_addr }) }
        let number = bits(address)
        all.append(["address": [24, 16, 8, 0].map { String(number >> UInt32($0) & 255) }.joined(separator: "."), "prefix": bits(mask).nonzeroBitCount])
      }
      return all
    }
  }
}

/// One connection. It holds itself until it has said what became of it, once.
private final class Exchange {
  private let queue = DispatchQueue(label: "dev.solum.home-line")
  private let connection: NWConnection
  private let request: Data, wait: Double
  private var connect: Double
  private var promise: Promise?, own: Exchange?, clock: DispatchWorkItem?
  private var sent = false, answer = Data()
  /// More than any answer of solumd.
  private static let most = 32 * 1024 * 1024

  init(to endpoint: NWEndpoint, key: String, request: Data, connect: Double, wait: Double, promise: Promise) {
    let tls = NWProtocolTLS.Options(), options = tls.securityProtocolOptions
    sec_protocol_options_set_min_tls_protocol_version(options, .TLSv13)
    sec_protocol_options_set_verify_block(options, { _, trust, complete in complete(Exchange.key(of: trust) == key) }, queue)
    let parameters = NWParameters(tls: tls)
    parameters.prohibitedInterfaceTypes = [.cellular]
    parameters.preferNoProxies = true
    connection = NWConnection(to: endpoint, using: parameters)
    self.request = request; self.connect = connect; self.wait = wait; self.promise = promise
  }

  func start() {
    own = self
    queue.async { [self] in
      after(connect) { [self] in end("ERR_UNSENT") }
      connection.stateUpdateHandler = { [self] state in
        switch state {
        case .ready: ready()
        case .waiting: if isDenied { denied() } else { end("ERR_UNSENT") }
        case .failed: end(answer.isEmpty ? (sent ? "ERR_BROKEN" : "ERR_UNSENT") : nil)
        case .cancelled: own = nil
        default: break
        }
      }
      connection.start(queue: queue)
    }
  }

  private var isDenied: Bool { connection.currentPath?.unsatisfiedReason == .localNetworkDenied }
  /// It is the same while the person has not answered the question of the system yet. The connection goes on by itself after a yes.
  private func denied() { after(connect) { [self] in end("ERR_DENIED") } }

  private func ready() {
    if request.isEmpty { end(nil); return }
    after(wait) { [self] in end("ERR_BROKEN") }
    sent = true
    connection.send(content: request, completion: .contentProcessed { [self] error in if error != nil { end("ERR_BROKEN") } })
    receive()
  }

  private func receive() {
    connection.receive(minimumIncompleteLength: 1, maximumLength: 256 * 1024) { [self] data, _, over, error in
      if let data { answer.append(data) }
      // Whether it is whole, its length says.
      if over || error != nil || answer.count > Exchange.most { end(answer.isEmpty ? "ERR_BROKEN" : nil) } else if promise != nil { receive() }
    }
  }

  private func after(_ seconds: Double, _ what: @escaping () -> Void) {
    clock?.cancel()
    let next = DispatchWorkItem(block: what)
    clock = next
    queue.asyncAfter(deadline: .now() + seconds, execute: next)
  }

  /// Without a code it went well.
  private func end(_ code: String?) {
    guard let promise else { return }
    self.promise = nil
    clock?.cancel(); clock = nil
    if let code { promise.reject(code, "The computer at home was not reached") } else { promise.resolve(answer) }
    connection.cancel()
  }

  /// SHA-256 of the public key as in a certificate (SubjectPublicKeyInfo), in Base64url. Only for P-256, the kind that Solum makes.
  private static func key(of trust: sec_trust_t) -> String? {
    guard let chain = SecTrustCopyCertificateChain(sec_trust_copy_ref(trust).takeRetainedValue()) as? [SecCertificate], let first = chain.first,
      let key = SecCertificateCopyKey(first), let point = SecKeyCopyExternalRepresentation(key, nil) as Data?, point.count == 65, point.first == 4 else { return nil }
    // iOS gives the bare point, and this goes before it.
    let before: [UInt8] = [0x30, 0x59, 0x30, 0x13, 0x06, 0x07, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x02, 0x01, 0x06, 0x08, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x03, 0x01, 0x07, 0x03, 0x42, 0x00]
    return Data(SHA256.hash(data: Data(before) + point)).base64EncodedString().replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
  }
}
