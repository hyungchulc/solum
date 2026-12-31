//! The microphone on Linux. WebKitGTK has no question of its own and refuses what nobody answers, so
//! Solum answers for each of its windows, and asks with a dialog before the first sound. On a Mac,
//! `media_permissions` and the system do this.
use crate::linux_dialog;
use gtk::{glib::thread_guard::ThreadGuard, prelude::*};
use std::{
    cell::{Cell, RefCell},
    rc::Rc,
};
use tauri::{plugin::TauriPlugin, Webview, Wry};
use webkit2gtk::{
    PermissionRequest, PermissionRequestExt, SettingsExt, UserMediaPermissionRequest,
    UserMediaPermissionRequestExt, WebViewExt,
};

#[derive(Debug, PartialEq)]
enum Answer {
    Refuse,
    Ask,
    Allow,
}

/// What a page asks for. Everything that is not a microphone is one kind, because Solum uses none of it:
/// camera, screen, location, notifications, the list of devices, a locked pointer.
#[derive(Clone, Copy, PartialEq)]
enum Wanted {
    Microphone,
    Other,
}
fn wanted(request: &PermissionRequest) -> Wanted {
    let media = request.downcast_ref::<UserMediaPermissionRequest>();
    media.map_or(Wanted::Other, |media| {
        kind(media.is_for_audio_device(), media.is_for_video_device())
    })
}
/// One question for both would open the camera with the yes for the microphone. A screen is neither.
fn kind(audio: bool, video: bool) -> Wanted {
    if audio && !video {
        Wanted::Microphone
    } else {
        Wanted::Other
    }
}

fn own_page(url: Option<&url::Url>) -> bool {
    // The packaged app is never a page of a server, also not of one on this computer.
    url.is_some_and(|url| {
        url.scheme() == "tauri"
            && url.host_str() == Some("localhost")
            && url.port().is_none()
            && url.username().is_empty()
            && url.password().is_none()
    })
}

/// As on a Mac: only the main window with Solum's own page, and only while the person is in it.
/// WebKitGTK does not say which frame asks. The page may load none (`frame-src 'none'`).
fn answer(
    wanted: Wanted,
    label: &str,
    url: Option<&url::Url>,
    focused: bool,
    allowed: bool,
) -> Answer {
    if wanted != Wanted::Microphone || label != "main" || !focused || !own_page(url) {
        Answer::Refuse
    } else if allowed {
        Answer::Allow
    } else {
        Answer::Ask
    }
}

/// Title, detail, no and yes.
fn copy(language: &str) -> [&'static str; 4] {
    match language {
        "ko" => ["Solum이 마이크를 쓰도록 허용할까요?", "회의 녹음처럼 직접 시작한 일에만 씁니다. 직접 보내지 않는 한 소리는 이 컴퓨터에만 남습니다. 허용하면 Solum을 종료할 때까지 다시 묻지 않습니다.", "허용 안 함", "허용"],
        "ja" => ["Solum にマイクの使用を許可しますか？", "会議の録音など、自分で始めたことにだけ使います。自分で送らない限り、音声はこのコンピュータに残ります。許可すると、Solum を終了するまで再び確認しません。", "許可しない", "許可"],
        "zh-Hans" => ["允许 Solum 使用麦克风吗？", "只用于你自己开始的操作，例如录制会议。除非你自己发送，声音会留在这台电脑上。允许后，在退出 Solum 之前不会再问。", "不允许", "允许"],
        "zh-Hant" => ["要允許 Solum 使用麥克風嗎？", "只用於你自己開始的操作，例如錄製會議。除非你自己傳送，聲音會留在這台電腦上。允許後，在結束 Solum 之前不會再問。", "不允許", "允許"],
        "es" => ["¿Permitir que Solum use el micrófono?", "Solo para lo que inicies tú, como grabar una reunión. El sonido se queda en este equipo salvo que lo envíes tú. Si lo permites, Solum no vuelve a preguntar hasta que se cierre.", "No permitir", "Permitir"],
        "pt-BR" => ["Permitir que o Solum use o microfone?", "Só para o que você iniciar, como gravar uma reunião. O som fica neste computador, a menos que você o envie. Se permitir, o Solum não pergunta de novo até ser encerrado.", "Não permitir", "Permitir"],
        "fr" => ["Autoriser Solum à utiliser le microphone ?", "Seulement pour ce que vous lancez vous-même, comme l’enregistrement d’une réunion. Le son reste sur cet ordinateur, sauf si vous l’envoyez. Si vous autorisez, Solum ne redemande pas avant d’être quitté.", "Ne pas autoriser", "Autoriser"],
        "de" => ["Darf Solum das Mikrofon benutzen?", "Nur für das, was du selbst startest, etwa die Aufnahme einer Besprechung. Der Ton bleibt auf diesem Computer, außer du verschickst ihn. Nach einem Ja fragt Solum erst nach dem nächsten Start wieder.", "Nicht erlauben", "Erlauben"],
        "sv" => ["Får Solum använda mikrofonen?", "Bara för det du själv startar, till exempel att spela in ett möte. Ljudet stannar på den här datorn om du inte skickar det. Efter ett ja frågar Solum inte igen förrän appen har avslutats.", "Tillåt inte", "Tillåt"],
        _ => ["Let Solum use the microphone?", "Only for what you start yourself, such as recording a meeting. The sound stays on this computer unless you send it. After a yes, Solum does not ask again until it is quit.", "Don’t allow", "Allow"],
    }
}

struct Microphone {
    webview: Webview,
    /// Until Solum ends. A no is not kept, because there is no place where it could be taken back.
    allowed: Cell<bool>,
    /// More than one can come before the person has answered. One question is for all of them.
    waiting: RefCell<Vec<PermissionRequest>>,
}
impl Microphone {
    fn asked(self: &Rc<Self>, request: &PermissionRequest) {
        let (window, url) = (self.webview.window(), self.webview.url().ok());
        let focused = window.is_focused().unwrap_or(false);
        let wanted = wanted(request);
        let label = self.webview.label();
        match answer(wanted, label, url.as_ref(), focused, self.allowed.get()) {
            Answer::Refuse => request.deny(),
            Answer::Allow => request.allow(),
            Answer::Ask => {
                self.waiting.borrow_mut().push(request.clone());
                if self.waiting.borrow().len() == 1 {
                    self.ask();
                }
            }
        }
    }
    fn ask(self: &Rc<Self>) {
        // The language of the app is known to its page. It only picks one of the texts above. This comes
        // back on the thread of the window, also when the page is gone, and then the text is English.
        let mine = ThreadGuard::new(self.clone());
        let language =
            self.webview
                .eval_with_callback("document.documentElement.lang", move |language| {
                    let mine = mine.get_ref();
                    let after = mine.clone();
                    let Ok(parent) = mine.webview.window().gtk_window() else {
                        return mine.answered(false);
                    };
                    let words = copy(language.trim_matches('"'));
                    linux_dialog::ask(&parent, words, move |yes| after.answered(yes));
                });
        if language.is_err() {
            self.answered(false);
        }
    }
    fn answered(&self, yes: bool) {
        // The page can have changed while the question was open.
        let yes = yes && own_page(self.webview.url().ok().as_ref());
        self.allowed.set(yes);
        for request in self.waiting.take() {
            if yes {
                request.allow();
            } else {
                request.deny();
            }
        }
    }
}

/// For each window as soon as it is there.
pub fn plugin() -> TauriPlugin<Wry> {
    tauri::plugin::Builder::new("linux-media")
        .on_webview_ready(|webview| {
            let owner = webview.clone();
            // Without an answer of Solum, WebKitGTK refuses.
            let _ = webview.with_webview(move |platform| {
                let view = platform.inner();
                if let Some(settings) = WebViewExt::settings(&view) {
                    settings.set_enable_media_stream(true);
                    settings.set_enable_webrtc(false);
                    // Made-up microphones that beep, for a computer that has none.
                    #[cfg(debug_assertions)]
                    if std::env::var_os("SOLUM_MOCK_MICROPHONE").is_some() {
                        settings.set_enable_mock_capture_devices(true);
                    }
                }
                let microphone = Rc::new(Microphone {
                    webview: owner,
                    allowed: Cell::new(false),
                    waiting: RefCell::default(),
                });
                view.connect_permission_request(move |_, request| {
                    microphone.asked(request);
                    true
                });
            });
        })
        .build()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn of(label: &str, url: &str, focused: bool, allowed: bool) -> Answer {
        let url = url::Url::parse(url).unwrap();
        answer(Wanted::Microphone, label, Some(&url), focused, allowed)
    }

    #[test]
    fn asks_once_for_the_microphone_in_the_main_window() {
        assert_eq!(of("main", "tauri://localhost/", true, false), Answer::Ask);
        assert_eq!(of("main", "tauri://localhost/", true, true), Answer::Allow);
    }
    #[test]
    fn a_yes_is_for_no_other_window_page_or_time() {
        for label in [
            "quick-capture",
            "captions-overlay",
            "native-timeline",
            "quick-write",
            "",
        ] {
            assert_eq!(of(label, "tauri://localhost/", true, true), Answer::Refuse);
        }
        assert_eq!(
            of("main", "tauri://localhost/", false, true),
            Answer::Refuse
        );
        for url in [
            "https://localhost/",
            "http://127.0.0.1:1420/",
            "http://tauri.localhost/",
            "tauri://localhost:99/",
            "tauri://user:pass@localhost/",
            "tauri://localhost.example/",
            "file:///index.html",
            "about:blank",
        ] {
            assert_eq!(of("main", url, true, true), Answer::Refuse, "{url}");
        }
        let nowhere = answer(Wanted::Microphone, "main", None, true, true);
        assert_eq!(nowhere, Answer::Refuse);
    }
    #[test]
    fn nothing_but_a_microphone_alone_is_asked_for_or_allowed() {
        let own = url::Url::parse("tauri://localhost/").unwrap();
        assert!(kind(true, false) == Wanted::Microphone);
        // A camera, both at once, and a screen, which is neither.
        for (audio, video) in [(false, true), (true, true), (false, false)] {
            let wanted = kind(audio, video);
            for allowed in [false, true] {
                let answer = answer(wanted, "main", Some(&own), true, allowed);
                assert_eq!(answer, Answer::Refuse);
            }
        }
    }
    #[test]
    fn the_question_is_in_each_language_and_in_english_otherwise() {
        let mut titles = std::collections::HashSet::new();
        for language in [
            "en", "ko", "ja", "zh-Hans", "zh-Hant", "es", "pt-BR", "fr", "de", "sv",
        ] {
            let [title, detail, no, yes] = copy(language);
            assert!(
                titles.insert(title) && title.contains("Solum"),
                "{language}"
            );
            assert!(!detail.is_empty() && no != yes, "{language}");
        }
        assert_eq!(copy(""), copy("en"));
    }
}
