import CoreGraphics
import Foundation
import ImageIO

/// The picture that is kept beside the text, small enough for one line of the pipe.
enum CapturePicture {
    static let longestSide=1920
    static let limit=4*1024*1024

    static func jpeg(_ image:CGImage)->Data? {
        let data=NSMutableData()
        guard let file=CGImageDestinationCreateWithData(data as CFMutableData,"public.jpeg" as CFString,1,nil) else{return nil}
        let options:[CFString:Any]=[kCGImageDestinationLossyCompressionQuality:0.6,kCGImageDestinationImageMaxPixelSize:longestSide]
        CGImageDestinationAddImage(file,image,options as CFDictionary)
        guard CGImageDestinationFinalize(file),data.length>0,data.length<=limit else{return nil}
        return data as Data
    }
}
