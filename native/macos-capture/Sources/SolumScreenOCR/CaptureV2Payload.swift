import Foundation
import CryptoKit
import CoreFoundation
import ApplicationServices

/// Typed content on the already verified, bounded private helper stream.
/// JSON.stringify-compatible canonical values with no number ambiguity. The
/// host/writer independently validates the actual decoded fields and digest.
internal enum CaptureV2Payload {
    private static let metadataLimit=64*1024
    private static let textLimit=1024*1024
    private static let sampleLimit=7*1024*1024
    private static func json(_ object:Any)->Data? {
        try? JSONSerialization.data(withJSONObject:object,options:[.sortedKeys,.withoutEscapingSlashes])
    }
    private static func hash(_ domain:String,_ bytes:Data)->String {
        SHA256.hash(data:Data((domain+"\0").utf8)+bytes).map{String(format:"%02x",$0)}.joined()
    }
    private static func decode(_ encoded:String,limit:Int)->Data? {
        guard encoded.utf8.count<=((limit+2)/3)*4,let bytes=Data(base64Encoded:encoded),bytes.count<=limit,
              bytes.base64EncodedString()==encoded else{return nil}
        return bytes
    }
    private static func flag(_ x:Any)->Bool? {
        guard let n=x as? NSNumber,CFGetTypeID(n)==CFBooleanGetTypeID()else{return nil};return n.boolValue
    }
    private static func number(_ x:Any)->UInt64? {
        guard let n=x as? NSNumber,CFGetTypeID(n) != CFBooleanGetTypeID(),n.doubleValue.isFinite,
              n.doubleValue>=0,n.doubleValue<=9_007_199_254_740_991,n.doubleValue.rounded(.towardZero)==n.doubleValue else{return nil}
        return n.uint64Value
    }
    static func policy(_ encoded:String,matching digest:String)->NativeWirePolicy? {
        guard let bytes=decode(encoded,limit:metadataLimit),hash("solum-capture-policy-v2",bytes)==digest,
              let array=(try? JSONSerialization.jsonObject(with:bytes)) as? [Any],array.count==8,
              number(array[0]) != nil,flag(array[1]) == true,let interval=number(array[2]),(1...86400).contains(interval),
              let apps=array[3] as? [String],let notifications=array[4] as? [String],let keywords=array[5] as? [String],
              flag(array[6])==true,flag(array[7]) != nil,json(array)==bytes else{return nil}
        return NativeWirePolicy(enabled:true,excludedApps:apps,excludedTitles:apps,excludedNotificationApps:notifications,
                                excludedNotificationKeywords:keywords,skipSecureFields:true)
    }
    private static func nonempty(_ value:String)->Bool { !value.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty }
    private static func pair(_ app:NativeWireApp)->[String]{[app.name,app.bundleId]}
    private static func app(_ app:NativeWireApp)->[String:String]{["name":app.name,"bundleId":app.bundleId]}
    private static func fields(_ c:NativeWireContext)->[String:Any] {
        ["activeApp":app(c.activeApp),"windowTitle":c.windowTitle,"windowIdentity":c.windowIdentity,"displayId":c.displayId,
         "visibleApps":c.visibleApps.map(app),"visibleNotificationApps":c.visibleNotificationApps.map(app),"visibleWindowTitles":c.visibleWindowTitles,
         "hasCompleteSourceInventory":c.hasCompleteSourceInventory,"secureFieldActive":c.secureFieldActive]
    }
    private static func valid(_ c:NativeWireContext)->Bool {
        c.hasCompleteSourceInventory && !c.secureFieldActive && c.displayId>0 && nonempty(c.windowTitle) && nonempty(c.windowIdentity) &&
        ([c.activeApp]+c.visibleApps+c.visibleNotificationApps).allSatisfy{nonempty($0.name)&&nonempty($0.bundleId)} &&
        c.visibleWindowTitles.allSatisfy(nonempty)
    }
    static func contextDigest(_ c:NativeWireContext)->String? {
        guard valid(c),let bytes=json([pair(c.activeApp),c.windowTitle,c.windowIdentity,c.displayId,c.visibleApps.map(pair),
             c.visibleNotificationApps.map(pair),c.visibleWindowTitles,c.hasCompleteSourceInventory,c.secureFieldActive] as [Any]),
             bytes.count<=metadataLimit else{return nil}
        return hash("solum-capture-writer-context-v1",bytes)
    }
    static func context(_ c:NativeWireContext)->String? {
        guard valid(c),let bytes=json(fields(c)),bytes.count<=metadataLimit else{return nil}
        return bytes.base64EncodedString()
    }
    static func sample(_ s:NativeWireSample)->String? {
        guard valid(s.context),context(s.context) != nil,s.text.utf8.count<=textLimit,
              // NativeOwnedCapture formats this exact UTC timestamp before OCR.
              s.capturedAt.utf8.count==24,s.capturedAt.range(of:#"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$"#,options:.regularExpression) != nil,
              let bytes=json(["context":fields(s.context),"text":s.text,"capturedAt":s.capturedAt]),bytes.count<=sampleLimit else{return nil}
        return bytes.base64EncodedString()
    }
}

/// The real source is created only after verified-parent admission and
/// a fresh, explicit native consent session. No permission request,
/// display-wide capture, or audio. The writer grant still precedes pixels.
@MainActor
internal func makeMacCaptureV2Owner(currentAuthority:@escaping @MainActor ()->Bool)->any NativeCaptureProtocolOwner {
    NativeOwnedCapture(source:MacWindowCaptureSource(),secureState:{NativeSecureFieldProbe.read()},currentAuthority:currentAuthority,
                       securePermission:{AXIsProcessTrusted()},switchWait:.seconds(4))
}
