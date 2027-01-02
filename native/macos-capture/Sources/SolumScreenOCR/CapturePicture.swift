import CoreGraphics
import Foundation
import ImageIO

/// Which picture the daemon asks for in a capture: a stored capture is HEIC as in Reprise (#955); the frozen screen of
/// the overlay (#954) is JPEG, which its route and overlay take and which is never stored.
public enum CapturePictureFormat: String, Sendable {
    case heic, jpeg
}

/// The picture that is kept beside the text, small enough for one line of the pipe.
enum CapturePicture {
    static let limit=4*1024*1024
    /// Reprise's picture: HEIC at quality 0.85 (#955). From there down, only when one line of the pipe needs it.
    /// Every pixel of the display is kept when it fits; the quality goes down before the size.
    static let qualities:[Double]=[0.85,0.7,0.55,0.4,0.3,0.2,0.1]
    static let fallbackSides=[3840,2560,1920]

    /// HEIC at 0.85 with every pixel below the menu bar, as Reprise stores a screen. A Mac that cannot encode HEIC
    /// still gets the picture as JPEG, as Reprise falls back.
    static func heic(_ image:CGImage,cutTop:Int=0)->Data? {
        encoded(image,cutTop:cutTop,type:"public.heic") ?? jpeg(image,cutTop:cutTop)
    }

    /// JPEG, for the frozen screen of the overlay (#954), which is kept in memory only.
    static func jpeg(_ image:CGImage,cutTop:Int=0)->Data? {
        encoded(image,cutTop:cutTop,type:"public.jpeg")
    }

    /// `cutTop` rows of the menu bar are left out of the stored picture. The picture keeps every pixel of the display
    /// and is made to fit one line of the pipe (at most 4 MB); only a screen that cannot fit that way is made smaller.
    private static func encoded(_ image:CGImage,cutTop:Int,type:String)->Data? {
        let band=min(max(0,cutTop),max(0,image.height-1))
        let screen=band>0 ? (image.cropping(to:CGRect(x:0,y:band,width:image.width,height:image.height-band)) ?? image) : image
        for quality in qualities {
            if let data=encode(screen,type:type,maxPixelSize:nil,quality:quality),data.count<=limit { return data }
        }
        let longest=max(screen.width,screen.height)
        for side in fallbackSides where side<longest {
            if let data=encode(screen,type:type,maxPixelSize:side,quality:0.6),data.count<=limit { return data }
        }
        return nil
    }

    private static func encode(_ image:CGImage,type:String,maxPixelSize:Int?,quality:Double)->Data? {
        let data=NSMutableData()
        guard let file=CGImageDestinationCreateWithData(data as CFMutableData,type as CFString,1,nil) else{return nil}
        var options:[CFString:Any]=[kCGImageDestinationLossyCompressionQuality:quality]
        if let maxPixelSize { options[kCGImageDestinationImageMaxPixelSize]=maxPixelSize }
        CGImageDestinationAddImage(file,image,options as CFDictionary)
        guard CGImageDestinationFinalize(file),data.length>0 else{return nil}
        return data as Data
    }
}
