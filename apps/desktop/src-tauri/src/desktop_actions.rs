//! Narrow packaged desktop intents. Tauri/Wry's URL callback exposes no
//! WKNavigationAction user-gesture bit. A focused packaged main and a direct
//! frontend click are necessary, but not sufficient proof of native intent;
//! a one-use native confirmation is required before leaving Solum or saving.
use std::{
    ffi::{c_char, CStr, CString},
    os::unix::ffi::OsStrExt,
    path::Path,
    sync::atomic::{AtomicBool, Ordering},
};
#[cfg(target_os = "macos")]
use std::time::{Duration, Instant};
use base64::{engine::general_purpose::STANDARD, Engine as _};
use tauri::WebviewWindow;
#[cfg(target_os = "linux")]
pub use crate::linux_dialog::{open, review};

const MAX_BYTES: usize = 16 * 1024 * 1024;
const MAX_URL: usize = 1600;
static BUSY: AtomicBool = AtomicBool::new(false);
pub struct ActionGuard;
impl ActionGuard {
    pub fn acquire() -> Option<Self> {
        BUSY.compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire).ok().map(|_| Self)
    }
}
impl Drop for ActionGuard {
    fn drop(&mut self) { BUSY.store(false, Ordering::Release); }
}
/// Main, or the one Quick Ask/Timeline window that is on the screen now. A link
/// in an answer there needs the same click, review and workspace as in main.
pub fn trusted(window: &WebviewWindow) -> bool {
    (window.label() == "main" || crate::native_timeline::presented(window))
        && crate::managed_daemon::trusted_window(window)
        && window.is_visible().unwrap_or(false) && window.is_focused().unwrap_or(false)
        && window.url().ok().is_some_and(|u| u.scheme()=="tauri" && u.host_str()==Some("localhost")
            && u.port().is_none() && u.username().is_empty() && u.password().is_none())
}
fn control(text:&str)->bool {
    text.chars().any(|c| c.is_control() || c.is_whitespace()
        || matches!(c,'\u{061c}'|'\u{200e}'|'\u{200f}'|'\u{202a}'..='\u{202e}'|'\u{2066}'..='\u{2069}'|'\u{feff}'))
}
fn encoded_control(text:&str)->bool {
    let mut current=text.as_bytes().to_vec();
    for _ in 0..4 {
        let mut next=Vec::with_capacity(current.len());
        let mut i=0;
        while i<current.len() {
            let byte=current[i];
            if byte==b'%' && i+2<current.len() {
                let hex=|b:u8| (b as char).to_digit(16).map(|v|v as u8);
                if let (Some(a),Some(b))=(hex(current[i+1]),hex(current[i+2])) {
                    let value=a*16+b;
                    if value.is_ascii_control(){return true}
                    next.push(value);i+=3;continue
                }
            }
            next.push(byte);i+=1;
        }
        if next==current{return false}
        current=next;
    }
    // Multiple nested percent encodings are not necessary for a safe link.
    current.contains(&b'%')
}
pub fn safe_link(text:&str)->Option<String>{
    if text.is_empty()||text.len()>MAX_URL||control(text)||text.contains('\\')||encoded_control(text){return None}
    if let Some(address)=text.strip_prefix("mailto:"){
        // A single bare recipient opens the user's compose window. No headers,
        // body, recipient lists, query, fragment, or percent-encoded content.
        let (local,domain)=address.split_once('@')?;
        if local.is_empty()||domain.is_empty()||!domain.contains('.')
            || !local.bytes().all(|b|b.is_ascii_alphanumeric()||b"._+-".contains(&b))
            || !domain.bytes().all(|b|b.is_ascii_alphanumeric()||b".-".contains(&b))
            || local.starts_with('.')||local.ends_with('.')||local.contains("..")
            || domain.split('.').any(|p|p.is_empty()||p.starts_with('-')||p.ends_with('-')) {return None}
        return Some(text.to_owned())
    }
    if !text.starts_with("https://")&&!text.starts_with("http://"){return None}
    let value=url::Url::parse(text).ok()?;
    if !matches!(value.scheme(),"https"|"http")||value.host_str().is_none()||!value.username().is_empty()||value.password().is_some(){return None}
    (value.as_str().len()<=MAX_URL).then(||value.to_string())
}
pub fn valid_name(name:&str)->bool{
    if name=="solum-sidebar-layout.json"{return true}
    if matches!(name,"solum-sent.json"|"solum-sent.csv"){return true}
    // Each has a Save button. desktopFiles.test.tsx compares this list with them.
    let date=[("solum-notes-",".zip"),("solum-problem-report-",".txt"),("solum-privacy-",".md"),("solum-notion-",".txt"),("solum-rated-answers-",".jsonl"),("solum-project-settings-",".json")]
        .iter().find_map(|(start,end)|name.strip_prefix(start)?.strip_suffix(end));
    date.is_some_and(|s|s.len()==10&&s.bytes().enumerate().all(|(i,b)|if matches!(i,4|7){b==b'-'}else{b.is_ascii_digit()}))
}
pub fn decode(name:&str,base64:&str)->Option<Vec<u8>>{
    if !valid_name(name)||base64.len()>MAX_BYTES.div_ceil(3)*4{return None}
    let decoded=STANDARD.decode(base64).ok()?;
    (decoded.len()<=MAX_BYTES && STANDARD.encode(&decoded)==base64).then_some(decoded)
}
extern "C" {
    #[cfg(target_os = "macos")]
    fn solum_capture_confirm_text_only(title:*const c_char,message:*const c_char,cancel:*const c_char,confirm:*const c_char)->bool;
    #[cfg(target_os = "macos")]
    fn solum_open_desktop_url(url:*const c_char)->bool;
    fn solum_write_download(folder:*const c_char,name:*const c_char,bytes:*const u8,len:usize,out:*mut c_char,outlen:usize)->i32;
}
pub(crate) fn review_copy(language:&str,save:bool)->(&'static str,&'static str,&'static str){
    match (language,save){
        ("ko",true)=>("다운로드 폴더에 파일을 저장할까요?","취소","저장"),
        ("ko",false)=>("이 링크를 시스템 앱에서 열까요?","취소","열기"),
        ("ja",true)=>("ダウンロードにファイルを保存しますか？","キャンセル","保存"),
        ("ja",false)=>("このリンクをシステムアプリで開きますか？","キャンセル","開く"),
        ("zh-Hans",true)=>("要把这个文件存储到“下载”文件夹吗？","取消","存储"),
        ("zh-Hans",false)=>("要在别的 App 中打开这个链接吗？","取消","打开"),
        ("zh-Hant",true)=>("要把這個檔案儲存到「下載項目」嗎？","取消","儲存"),
        ("zh-Hant",false)=>("要在別的 App 中打開這個連結嗎？","取消","打開"),
        ("es",true)=>("¿Guardar este archivo en Descargas?","Cancelar","Guardar"),
        ("es",false)=>("¿Abrir este enlace en otra app?","Cancelar","Abrir"),
        ("pt-BR",true)=>("Salvar este arquivo em Downloads?","Cancelar","Salvar"),
        ("pt-BR",false)=>("Abrir este link em outro app?","Cancelar","Abrir"),
        ("fr",true)=>("Enregistrer ce fichier dans Téléchargements ?","Annuler","Enregistrer"),
        ("fr",false)=>("Ouvrir ce lien dans une autre app ?","Annuler","Ouvrir"),
        ("de",true)=>("Diese Datei in „Downloads“ speichern?","Abbrechen","Speichern"),
        ("de",false)=>("Diesen Link in einer anderen App öffnen?","Abbrechen","Öffnen"),
        ("sv",true)=>("Vill du spara filen i Hämtade filer?","Avbryt","Spara"),
        ("sv",false)=>("Vill du öppna länken i en annan app?","Avbryt","Öppna"),
        (_,true)=>("Save this file in Downloads?","Cancel","Save"),
        _=>("Open this link in another app?","Cancel","Open"),
    }
}
#[cfg(target_os = "macos")]
pub async fn review(window:&WebviewWindow,detail:String,save:bool,language:&str)->Result<bool,String>{
    let (title,cancel,confirm)=review_copy(language,save);
    let string=|s:&str|CString::new(s).map_err(|_|"Invalid desktop action.".to_owned());
    let (title,detail,cancel,confirm)=(string(title)?,string(&detail)?,string(cancel)?,string(confirm)?);
    let (tx,rx)=std::sync::mpsc::sync_channel(1);
    let window_now=window.clone();
    let deadline=Instant::now()+Duration::from_secs(120);
    window.run_on_main_thread(move||{
        let accepted=Instant::now()<deadline&&trusted(&window_now)&&{crate::native_timeline::keep_open_for_review(&window_now);true}&&unsafe{solum_capture_confirm_text_only(title.as_ptr(),detail.as_ptr(),cancel.as_ptr(),confirm.as_ptr())};
        let _=tx.send(accepted);
    }).map_err(|_|"Desktop action unavailable.")?;
    tauri::async_runtime::spawn_blocking(move||rx.recv_timeout(deadline.saturating_duration_since(Instant::now())))
        .await.map_err(|_|"Desktop action unavailable.".to_owned())?
        .map_err(|_|"Desktop action unavailable.".to_owned())
}
#[cfg(target_os = "macos")]
pub async fn open(window:&WebviewWindow,url:String,current:impl FnOnce()->bool+Send+'static)->Result<(),String>{
    let address=CString::new(url).map_err(|_|"Invalid desktop link.")?;
    let caller=window.clone();
    let (tx,rx)=std::sync::mpsc::sync_channel(1);
    let deadline=Instant::now()+Duration::from_secs(3);
    window.run_on_main_thread(move||{
        let opened=Instant::now()<deadline&&trusted(&caller)&&current()&&unsafe{solum_open_desktop_url(address.as_ptr())};
        let _=tx.send(opened);
    }).map_err(|_|"Desktop action unavailable.")?;
    let opened=tauri::async_runtime::spawn_blocking(move||rx.recv_timeout(deadline.saturating_duration_since(Instant::now())))
        .await.map_err(|_|"Desktop action unavailable.")?.map_err(|_|"Desktop action unavailable.")?;
    if !opened{return Err("Desktop action unavailable.".into())} Ok(())
}
pub fn save(folder:&Path,name:&str,bytes:&[u8])->Result<String,String>{
    // On Linux the home folder or Downloads is often a link to another drive, which its owner made. It is followed once,
    // here. From there on no part of the path may be a link, as on a Mac.
    #[cfg(target_os = "linux")]
    let folder=&folder.canonicalize().map_err(|_|"Unsafe Downloads folder.")?;
    let folder=CString::new(folder.as_os_str().as_bytes()).map_err(|_|"Unsafe Downloads folder.")?;
    let name=CString::new(name).map_err(|_|"Invalid download name.")?;
    let mut out=[0 as c_char;256];
    let code=unsafe{solum_write_download(folder.as_ptr(),name.as_ptr(),bytes.as_ptr(),bytes.len(),out.as_mut_ptr(),out.len())};
    match code {
        0=>unsafe{CStr::from_ptr(out.as_ptr())}.to_str().map(str::to_owned).map_err(|_|"Download outcome uncertain.".to_owned()),
        2=>Err("Download outcome uncertain.".into()),
        _=>Err("Unsafe Downloads folder or file could not be saved.".into()),
    }
}
#[cfg(test)]
mod tests{
    use super::*;
    #[test] fn review_asks_in_each_language_and_in_english_otherwise(){
        let mut titles=std::collections::HashSet::new();
        for language in ["en","ko","ja","zh-Hans","zh-Hant","es","pt-BR","fr","de","sv"]{for save in [true,false]{
            let (title,cancel,confirm)=review_copy(language,save);
            assert!(titles.insert(title)&&!cancel.is_empty()&&cancel!=confirm,"{language}");
        }}
        assert_eq!(review_copy("de",true),("Diese Datei in „Downloads“ speichern?","Abbrechen","Speichern"));
        assert_eq!(review_copy("it",false),review_copy("en",false));
    }
    #[cfg(target_os = "linux")]
    #[test] fn a_file_goes_into_a_linked_downloads_folder_and_never_over_another(){
        use std::{fs,os::unix::fs::{symlink,PermissionsExt}};
        let root=std::env::temp_dir().join(format!("solum-save-{}",std::process::id()));
        let _=fs::remove_dir_all(&root);
        let (drive,downloads)=(root.join("drive"),root.join("Downloads"));
        fs::create_dir_all(&drive).unwrap();
        fs::set_permissions(&drive,fs::Permissions::from_mode(0o755)).unwrap();
        symlink(&drive,&downloads).unwrap();
        assert_eq!(save(&downloads,"solum-sent.csv",b"one").as_deref(),Ok("solum-sent.csv"));
        assert_eq!(save(&downloads,"solum-sent.csv",b"two").as_deref(),Ok("solum-sent 2.csv"));
        assert_eq!(fs::read(drive.join("solum-sent.csv")).unwrap(),b"one");
        assert_eq!(fs::read_dir(&drive).unwrap().count(),2);
        // Everybody may write there.
        fs::set_permissions(&drive,fs::Permissions::from_mode(0o777)).unwrap();
        assert!(save(&downloads,"solum-sent.csv",b"three").is_err());
        assert!(save(&root.join("none"),"solum-sent.csv",b"three").is_err());
        fs::remove_dir_all(&root).unwrap();
    }
    #[test] fn exact_link_and_bare_mailto_only(){
        for url in ["https://example.invalid/path?q=%20","http://127.0.0.1:3000/","mailto:fixture+qa@example.invalid"]{assert!(safe_link(url).is_some(),"{url}");}
        for url in ["javascript:alert(1)","file:///etc/passwd","https://me:pass@example.invalid/","https://example.invalid/%0d%0a","https://example.invalid/%250a","mailto:fixture@example.invalid?bcc=other@example.invalid","mailto:fixture@example.invalid%0d%0aBcc:other@example.invalid","mailto:one@example.invalid,two@example.invalid","mailto:one@example.invalid#other","https:\\example.invalid"]{assert!(safe_link(url).is_none(),"{url}");}
    }
    #[test] fn exact_export_names_and_canonical_bounded_content(){
        assert!(valid_name("solum-sidebar-layout.json")&&!valid_name("solum-dashboard-layout.json"));
        assert_eq!(decode("solum-problem-report-2030-01-01.txt","YQ=="),Some(vec![b'a']));
        for name in ["solum-notes-2030-01-01.zip","solum-privacy-2030-01-01.md","solum-notion-2030-01-01.txt","solum-project-settings-2030-01-01.json","solum-sent.json"]{assert!(valid_name(name),"{name}");}
        for name in ["solum-privacy-2030-01-01.txt","solum-notion-2030-01-01.zip","solum-privacy-.md","solum-other-2030-01-01.txt","../solum-sent.csv","fake.txt","solum-sent.exe","solum-notes-2030-01-01.zip/","solum-sent.csv\n"]{assert!(!valid_name(name));}
        for data in ["YQ","YQ===","YQ==\n","Y!Q="]{assert!(decode("solum-sent.csv",data).is_none());}
    }
}
