import CoreGraphics
import Foundation
import ImageIO

/// The picture that is kept beside the text, small enough for one line of the pipe.
enum CapturePicture {
    static let limit=4*1024*1024
    /// From the best quality down. Every pixel of the display is kept when it fits; the quality goes down before the size.
    static let qualities:[Double]=[0.85,0.7,0.55,0.4,0.3,0.2,0.1]
    static let fallbackSides=[3840,2560,1920]

    /// `cutTop` rows of the menu bar are left out of the stored picture. The picture keeps every pixel of the display
    /// and is made to fit one line of the pipe (at most 4 MB); only a screen that cannot fit that way is made smaller.
    static func jpeg(_ image:CGImage,cutTop:Int=0)->Data? {
        let band=min(max(0,cutTop),max(0,image.height-1))
        let screen=band>0 ? (image.cropping(to:CGRect(x:0,y:band,width:image.width,height:image.height-band)) ?? image) : image
        for quality in qualities {
            if let data=encode(screen,maxPixelSize:nil,quality:quality),data.count<=limit { return data }
        }
        let longest=max(screen.width,screen.height)
        for side in fallbackSides where side<longest {
            if let data=encode(screen,maxPixelSize:side,quality:0.6),data.count<=limit { return data }
        }
        return nil
    }

    private static func encode(_ image:CGImage,maxPixelSize:Int?,quality:Double)->Data? {
        let data=NSMutableData()
        guard let file=CGImageDestinationCreateWithData(data as CFMutableData,"public.jpeg" as CFString,1,nil) else{return nil}
        var options:[CFString:Any]=[kCGImageDestinationLossyCompressionQuality:quality]
        if let maxPixelSize { options[kCGImageDestinationImageMaxPixelSize]=maxPixelSize }
        CGImageDestinationAddImage(file,image,options as CFDictionary)
        guard CGImageDestinationFinalize(file),data.length>0 else{return nil}
        return data as Data
    }
}
