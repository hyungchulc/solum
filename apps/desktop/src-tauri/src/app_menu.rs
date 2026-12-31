//! The menu of the app in the menu bar of a Mac, in the language of the app. Tauri would make one that is always English
//! and has no Settings and no Help. Windows and Linux have no such menu.
//!
//! What stands in it is plain data. That and the code that hands it to Tauri compile in the tests of every system.
use tauri::{
    menu::{
        AboutMetadata, Menu, MenuItem, MenuItemKind, PredefinedMenuItem, Submenu, HELP_SUBMENU_ID,
        WINDOW_SUBMENU_ID,
    },
    Manager,
};

/// In the order of `LANGUAGES` in packages/core/src/languages.ts, as in `tray.rs`.
type Texts = [&'static str; 10];

/// The place of a language in `Texts`. English for what is not known.
fn place(language: &str) -> usize {
    match language {
        "ko" => 1,
        "ja" => 2,
        "zh-Hans" => 3,
        "zh-Hant" => 4,
        "es" => 5,
        "pt-BR" => 6,
        "fr" => 7,
        "de" => 8,
        "sv" => 9,
        _ => 0,
    }
}

/// What macOS does itself. Undo to SelectAll go to what has the focus: without them the keys for copy and paste do nothing.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum System {
    About,
    Services,
    Hide,
    HideOthers,
    ShowAll,
    Quit,
    CloseWindow,
    Undo,
    Redo,
    Cut,
    Copy,
    Paste,
    SelectAll,
    Fullscreen,
    Minimize,
    Zoom,
    BringAllToFront,
}

/// What the main window does. It hears one event, as from the menu of the tray.
#[derive(Debug, PartialEq, Eq)]
struct Tell {
    id: &'static str,
    event: &'static str,
    key: Option<&'static str>,
    /// Brings the main window to the front first.
    front: bool,
}

/// `solum:tray-open-note` is the one of the tray: the small window for a note opens, and the main window stays as it is.
/// The keys for it are the user's own, in Settings, so the menu names none.
const NOTE: Tell = Tell {
    id: "menu-note",
    event: "solum:tray-open-note",
    key: None,
    front: false,
};
const SETTINGS: Tell = Tell {
    id: "menu-settings",
    event: "solum:menu-settings",
    key: Some("CmdOrCtrl+,"),
    front: true,
};
const HELP: Tell = Tell {
    id: "menu-help",
    event: "solum:menu-help",
    key: None,
    front: true,
};
const SHORTCUTS: Tell = Tell {
    id: "menu-shortcuts",
    event: "solum:menu-shortcuts",
    key: None,
    front: true,
};
/// The same as in the menu of the tray.
const UPDATES: Tell = Tell {
    id: "menu-updates",
    event: "solum:check-updates",
    key: None,
    front: true,
};
const TELLS: [&Tell; 5] = [&NOTE, &SETTINGS, &HELP, &SHORTCUTS, &UPDATES];

#[derive(Debug)]
enum Entry {
    Line,
    System(System, Texts),
    Tell(&'static Tell, Texts),
}

struct Group {
    /// Tauri tells macOS by these two which menu is the one for the windows and which the one for help.
    id: &'static str,
    title: Texts,
    entries: &'static [Entry],
}

const MENU: [Group; 6] = [
    // macOS writes the name of the app here, whatever this says.
    Group {
        id: "menu-app",
        title: ["Solum"; 10],
        entries: &[
            Entry::System(
                System::About,
                [
                    "About Solum",
                    "Solum에 관하여",
                    "Solum について",
                    "关于 Solum",
                    "關於 Solum",
                    "Acerca de Solum",
                    "Sobre o Solum",
                    "À propos de Solum",
                    "Über Solum",
                    "Om Solum",
                ],
            ),
            Entry::Tell(
                &UPDATES,
                [
                    "Check for updates",
                    "업데이트 확인",
                    "アップデートを確認",
                    "检查更新",
                    "檢查更新",
                    "Buscar actualizaciones",
                    "Buscar atualizações",
                    "Rechercher des mises à jour",
                    "Nach Updates suchen",
                    "Sök efter uppdateringar",
                ],
            ),
            Entry::Line,
            Entry::Tell(
                &SETTINGS,
                [
                    "Settings…",
                    "설정…",
                    "設定…",
                    "设置…",
                    "設定…",
                    "Ajustes…",
                    "Ajustes…",
                    "Réglages…",
                    "Einstellungen …",
                    "Inställningar…",
                ],
            ),
            Entry::Line,
            Entry::System(
                System::Services,
                [
                    "Services",
                    "서비스",
                    "サービス",
                    "服务",
                    "服務",
                    "Servicios",
                    "Serviços",
                    "Services",
                    "Dienste",
                    "Tjänster",
                ],
            ),
            Entry::Line,
            Entry::System(
                System::Hide,
                [
                    "Hide Solum",
                    "Solum 가리기",
                    "Solum を非表示",
                    "隐藏 Solum",
                    "隱藏 Solum",
                    "Ocultar Solum",
                    "Ocultar o Solum",
                    "Masquer Solum",
                    "Solum ausblenden",
                    "Dölj Solum",
                ],
            ),
            Entry::System(
                System::HideOthers,
                [
                    "Hide Others",
                    "기타 가리기",
                    "ほかを非表示",
                    "隐藏其他",
                    "隱藏其他",
                    "Ocultar otros",
                    "Ocultar Outros",
                    "Masquer les autres",
                    "Andere ausblenden",
                    "Dölj övriga",
                ],
            ),
            Entry::System(
                System::ShowAll,
                [
                    "Show All",
                    "모두 보기",
                    "すべてを表示",
                    "全部显示",
                    "顯示全部",
                    "Mostrar todo",
                    "Mostrar Tudo",
                    "Tout afficher",
                    "Alle einblenden",
                    "Visa alla",
                ],
            ),
            Entry::Line,
            Entry::System(
                System::Quit,
                [
                    "Quit Solum",
                    "Solum 종료",
                    "Solum を終了",
                    "退出 Solum",
                    "結束 Solum",
                    "Salir de Solum",
                    "Encerrar o Solum",
                    "Quitter Solum",
                    "Solum beenden",
                    "Avsluta Solum",
                ],
            ),
        ],
    },
    Group {
        id: "menu-file",
        title: [
            "File",
            "파일",
            "ファイル",
            "文件",
            "檔案",
            "Archivo",
            "Arquivo",
            "Fichier",
            "Ablage",
            "Arkiv",
        ],
        entries: &[
            Entry::Tell(
                &NOTE,
                [
                    "New Note or Task",
                    "새로운 메모나 할 일",
                    "新規ノートまたはタスク",
                    "新建笔记或任务",
                    "新增筆記或任務",
                    "Nueva nota o tarea",
                    "Nova Nota ou Tarefa",
                    "Nouvelle note ou tâche",
                    "Neue Notiz oder Aufgabe",
                    "Ny anteckning eller uppgift",
                ],
            ),
            Entry::Line,
            Entry::System(
                System::CloseWindow,
                [
                    "Close Window",
                    "윈도우 닫기",
                    "ウインドウを閉じる",
                    "关闭窗口",
                    "關閉視窗",
                    "Cerrar ventana",
                    "Fechar Janela",
                    "Fermer la fenêtre",
                    "Fenster schließen",
                    "Stäng fönster",
                ],
            ),
        ],
    },
    Group {
        id: "menu-edit",
        title: [
            "Edit",
            "편집",
            "編集",
            "编辑",
            "編輯",
            "Edición",
            "Editar",
            "Édition",
            "Bearbeiten",
            "Redigera",
        ],
        entries: &[
            Entry::System(
                System::Undo,
                [
                    "Undo",
                    "실행 취소",
                    "取り消す",
                    "撤销",
                    "還原",
                    "Deshacer",
                    "Desfazer",
                    "Annuler",
                    "Widerrufen",
                    "Ångra",
                ],
            ),
            Entry::System(
                System::Redo,
                [
                    "Redo",
                    "실행 복귀",
                    "やり直す",
                    "重做",
                    "重做",
                    "Rehacer",
                    "Refazer",
                    "Rétablir",
                    "Wiederholen",
                    "Gör om",
                ],
            ),
            Entry::Line,
            Entry::System(
                System::Cut,
                [
                    "Cut",
                    "오려두기",
                    "カット",
                    "剪切",
                    "剪下",
                    "Cortar",
                    "Cortar",
                    "Couper",
                    "Ausschneiden",
                    "Klipp ut",
                ],
            ),
            Entry::System(
                System::Copy,
                [
                    "Copy",
                    "복사하기",
                    "コピー",
                    "拷贝",
                    "複製",
                    "Copiar",
                    "Copiar",
                    "Copier",
                    "Kopieren",
                    "Kopiera",
                ],
            ),
            Entry::System(
                System::Paste,
                [
                    "Paste",
                    "붙여넣기",
                    "ペースト",
                    "粘贴",
                    "貼上",
                    "Pegar",
                    "Colar",
                    "Coller",
                    "Einsetzen",
                    "Klistra in",
                ],
            ),
            Entry::System(
                System::SelectAll,
                [
                    "Select All",
                    "전체 선택",
                    "すべてを選択",
                    "全选",
                    "全選",
                    "Seleccionar todo",
                    "Selecionar Tudo",
                    "Tout sélectionner",
                    "Alles auswählen",
                    "Markera alla",
                ],
            ),
        ],
    },
    Group {
        id: "menu-view",
        title: [
            "View",
            "보기",
            "表示",
            "显示",
            "顯示方式",
            "Visualización",
            "Visualizar",
            "Présentation",
            "Darstellung",
            "Visa",
        ],
        // It goes in and out, and the text stays the same.
        entries: &[Entry::System(
            System::Fullscreen,
            [
                "Toggle Full Screen",
                "전체 화면 전환",
                "フルスクリーンの切り替え",
                "切换全屏幕",
                "切換全螢幕",
                "Activar o desactivar pantalla completa",
                "Alternar Tela Cheia",
                "Activer ou désactiver le mode plein écran",
                "Vollbildmodus ein/aus",
                "Växla helskärm",
            ],
        )],
    },
    Group {
        id: WINDOW_SUBMENU_ID,
        title: [
            "Window",
            "윈도우",
            "ウインドウ",
            "窗口",
            "視窗",
            "Ventana",
            "Janela",
            "Fenêtre",
            "Fenster",
            "Fönster",
        ],
        entries: &[
            Entry::System(
                System::Minimize,
                [
                    "Minimize",
                    "최소화",
                    "しまう",
                    "最小化",
                    "縮到最小",
                    "Minimizar",
                    "Minimizar",
                    "Placer dans le Dock",
                    "Im Dock ablegen",
                    "Minimera",
                ],
            ),
            Entry::System(
                System::Zoom,
                [
                    "Zoom",
                    "확대/축소",
                    "拡大/縮小",
                    "缩放",
                    "縮放",
                    "Zoom",
                    "Zoom",
                    "Réduire/agrandir",
                    "Zoomen",
                    "Zooma",
                ],
            ),
            Entry::Line,
            Entry::System(
                System::BringAllToFront,
                [
                    "Bring All to Front",
                    "모두 앞으로 가져오기",
                    "すべてを手前に移動",
                    "前置全部窗口",
                    "將所有視窗移至最前",
                    "Traer todo al frente",
                    "Trazer Todas para a Frente",
                    "Tout ramener au premier plan",
                    "Alle nach vorne bringen",
                    "Lägg alla framför",
                ],
            ),
        ],
    },
    Group {
        id: HELP_SUBMENU_ID,
        title: [
            "Help",
            "도움말",
            "ヘルプ",
            "帮助",
            "說明",
            "Ayuda",
            "Ajuda",
            "Aide",
            "Hilfe",
            "Hjälp",
        ],
        entries: &[
            Entry::Tell(
                &HELP,
                [
                    "Solum Help",
                    "Solum 도움말",
                    "Solum ヘルプ",
                    "Solum 帮助",
                    "Solum 說明",
                    "Ayuda de Solum",
                    "Ajuda do Solum",
                    "Aide de Solum",
                    "Solum-Hilfe",
                    "Solum Hjälp",
                ],
            ),
            Entry::Tell(
                &SHORTCUTS,
                [
                    "Keyboard Shortcuts",
                    "키보드 단축키",
                    "キーボードショートカット",
                    "键盘快捷键",
                    "鍵盤快速鍵",
                    "Atajos de teclado",
                    "Atalhos de Teclado",
                    "Raccourcis clavier",
                    "Tastenkürzel",
                    "Tangentbordsgenvägar",
                ],
            ),
        ],
    },
];

type Shown<T> = tauri::Result<T>;
type Kind = MenuItemKind<tauri::Wry>;

fn system_item(app: &tauri::AppHandle, what: System, text: &str) -> Shown<Kind> {
    let text = Some(text);
    let item = match what {
        System::About => {
            // The same that the menu of Tauri says.
            let package = app.package_info();
            let bundle = &app.config().bundle;
            PredefinedMenuItem::about(
                app,
                text,
                Some(AboutMetadata {
                    name: Some(package.name.clone()),
                    version: Some(package.version.to_string()),
                    copyright: bundle.copyright.clone(),
                    authors: bundle.publisher.clone().map(|publisher| vec![publisher]),
                    ..Default::default()
                }),
            )
        }
        System::Services => PredefinedMenuItem::services(app, text),
        System::Hide => PredefinedMenuItem::hide(app, text),
        System::HideOthers => PredefinedMenuItem::hide_others(app, text),
        System::ShowAll => PredefinedMenuItem::show_all(app, text),
        System::Quit => PredefinedMenuItem::quit(app, text),
        System::CloseWindow => PredefinedMenuItem::close_window(app, text),
        System::Undo => PredefinedMenuItem::undo(app, text),
        System::Redo => PredefinedMenuItem::redo(app, text),
        System::Cut => PredefinedMenuItem::cut(app, text),
        System::Copy => PredefinedMenuItem::copy(app, text),
        System::Paste => PredefinedMenuItem::paste(app, text),
        System::SelectAll => PredefinedMenuItem::select_all(app, text),
        System::Fullscreen => PredefinedMenuItem::fullscreen(app, text),
        System::Minimize => PredefinedMenuItem::minimize(app, text),
        System::Zoom => PredefinedMenuItem::zoom(app, text),
        System::BringAllToFront => PredefinedMenuItem::bring_all_to_front(app, text),
    }?;
    Ok(MenuItemKind::Predefined(item))
}

/// In English, until the window says which language the app has.
pub fn build(app: &tauri::AppHandle) -> Shown<Menu<tauri::Wry>> {
    let at = place("en");
    let menu = Menu::new(app)?;
    for group in &MENU {
        let shown = Submenu::with_id(app, group.id, group.title[at], true)?;
        for entry in group.entries {
            let item = match entry {
                Entry::Line => MenuItemKind::Predefined(PredefinedMenuItem::separator(app)?),
                Entry::System(what, texts) => system_item(app, *what, texts[at])?,
                Entry::Tell(tell, texts) => MenuItemKind::MenuItem(MenuItem::with_id(
                    app, tell.id, texts[at], true, tell.key,
                )?),
            };
            shown.append(&item)?;
        }
        menu.append(&shown)?;
    }
    Ok(menu)
}

/// The same items with other texts, so that nothing has to be put in its place again.
fn translate(menu: &Menu<tauri::Wry>, language: &str) -> Shown<()> {
    let at = place(language);
    for (group, shown) in MENU.iter().zip(menu.items()?) {
        let Some(shown) = shown.as_submenu() else {
            continue;
        };
        shown.set_text(group.title[at])?;
        for (entry, item) in group.entries.iter().zip(shown.items()?) {
            match (entry, item) {
                (Entry::System(_, texts), MenuItemKind::Predefined(item)) => {
                    item.set_text(texts[at])?;
                }
                (Entry::Tell(_, texts), MenuItemKind::MenuItem(item)) => {
                    item.set_text(texts[at])?
                }
                _ => {}
            }
        }
    }
    Ok(())
}

/// It also hears what is pressed in the menu of the tray, and the tray what is pressed here. Each knows its own.
pub fn pressed(app: &tauri::AppHandle, id: &str) {
    let Some(tell) = TELLS.iter().find(|tell| tell.id == id) else {
        return;
    };
    if tell.front {
        crate::tray::show_main(app);
    }
    if let Some(main) = app.get_webview_window("main") {
        let _ = main.eval(format!("window.dispatchEvent(new Event('{}'))", tell.event));
    }
}

/// The window says it at its start and whenever the language changes.
#[tauri::command]
pub fn set_app_menu_language(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    language: String,
) -> Result<(), String> {
    if window.label() != "main" {
        return Err("The menu of the app belongs to the main window".into());
    }
    let handle = app.clone();
    app.run_on_main_thread(move || {
        if let Some(menu) = handle.menu() {
            if let Err(error) = translate(&menu, &language) {
                eprintln!("The menu of the app kept its language: {error}");
            }
        }
    })
    .map_err(|_| "The menu of the app is unavailable".to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashSet;

    const LANGUAGES: [&str; 10] = [
        "en", "ko", "ja", "zh-Hans", "zh-Hant", "es", "pt-BR", "fr", "de", "sv",
    ];

    fn texts(group: &'static Group) -> impl Iterator<Item = &'static Texts> {
        let entries = group.entries.iter().filter_map(|entry| match entry {
            Entry::Line => None,
            Entry::System(_, texts) | Entry::Tell(_, texts) => Some(texts),
        });
        std::iter::once(&group.title).chain(entries)
    }

    /// The menu of a language as one reads it, with `-` for a line.
    fn read(language: &str) -> Vec<Vec<&'static str>> {
        let at = place(language);
        MENU.iter()
            .map(|group| {
                let entries = group.entries.iter().map(|entry| match entry {
                    Entry::Line => "-",
                    Entry::System(_, texts) | Entry::Tell(_, texts) => texts[at],
                });
                std::iter::once(group.title[at]).chain(entries).collect()
            })
            .collect()
    }

    #[test]
    fn has_the_menus_of_a_mac_in_their_order() {
        assert_eq!(
            read("en"),
            [
                vec![
                    "Solum",
                    "About Solum",
                    "Check for updates",
                    "-",
                    "Settings…",
                    "-",
                    "Services",
                    "-",
                    "Hide Solum",
                    "Hide Others",
                    "Show All",
                    "-",
                    "Quit Solum",
                ],
                vec!["File", "New Note or Task", "-", "Close Window"],
                vec![
                    "Edit",
                    "Undo",
                    "Redo",
                    "-",
                    "Cut",
                    "Copy",
                    "Paste",
                    "Select All"
                ],
                vec!["View", "Toggle Full Screen"],
                vec!["Window", "Minimize", "Zoom", "-", "Bring All to Front"],
                vec!["Help", "Solum Help", "Keyboard Shortcuts"],
            ]
        );
        assert_eq!(
            read("ko"),
            [
                vec![
                    "Solum",
                    "Solum에 관하여",
                    "업데이트 확인",
                    "-",
                    "설정…",
                    "-",
                    "서비스",
                    "-",
                    "Solum 가리기",
                    "기타 가리기",
                    "모두 보기",
                    "-",
                    "Solum 종료",
                ],
                vec!["파일", "새로운 메모나 할 일", "-", "윈도우 닫기"],
                vec![
                    "편집",
                    "실행 취소",
                    "실행 복귀",
                    "-",
                    "오려두기",
                    "복사하기",
                    "붙여넣기",
                    "전체 선택",
                ],
                vec!["보기", "전체 화면 전환"],
                vec!["윈도우", "최소화", "확대/축소", "-", "모두 앞으로 가져오기"],
                vec!["도움말", "Solum 도움말", "키보드 단축키"],
            ]
        );
    }

    #[test]
    fn has_every_text_in_every_language() {
        // Each language of the app has its own place, so none is shown in English by mistake.
        let places: Vec<_> = LANGUAGES.iter().map(|language| place(language)).collect();
        assert_eq!(places, (0..LANGUAGES.len()).collect::<Vec<_>>());
        let core = include_str!("../../../../packages/core/src/languages.ts");
        let list = LANGUAGES
            .map(|language| format!("\"{language}\""))
            .join(", ");
        assert!(core.contains(&format!("LANGUAGES = [{list}]")));
        for group in &MENU {
            for texts in texts(group) {
                for text in texts {
                    assert!(!text.is_empty() && text.trim() == *text, "{texts:?}");
                    // It would mark a key of the menu and not be shown.
                    assert!(!text.contains('&'), "{text}");
                }
            }
        }
        // A menu that says the same twice has a text in the wrong place.
        for language in LANGUAGES {
            for group in read(language) {
                let words: Vec<_> = group.iter().skip(1).filter(|text| **text != "-").collect();
                assert_eq!(
                    words.len(),
                    words.iter().collect::<HashSet<_>>().len(),
                    "{group:?}"
                );
            }
        }
    }

    #[test]
    fn an_unknown_language_is_english() {
        for language in ["", "it", "EN", "ko-KR", "'); alert(1)"] {
            assert_eq!(read(language), read("en"), "{language}");
        }
    }

    #[test]
    fn has_everything_of_macos_once() {
        let mut found = Vec::new();
        for group in &MENU {
            for entry in group.entries {
                if let Entry::System(what, _) = entry {
                    assert!(!found.contains(what), "{what:?}");
                    found.push(*what);
                }
            }
        }
        // In the edit menu, because the keys work only through it.
        assert!([
            System::Undo,
            System::Redo,
            System::Cut,
            System::Copy,
            System::Paste,
            System::SelectAll,
        ]
        .iter()
        .all(|what| MENU[2]
            .entries
            .iter()
            .any(|entry| matches!(entry, Entry::System(is, _) if is == what))));
        assert_eq!(found.len(), 17);
    }

    #[test]
    fn what_the_window_does_has_an_id_and_an_event_of_its_own() {
        let mut ids: HashSet<_> = MENU.iter().map(|group| group.id).collect();
        assert_eq!(ids.len(), MENU.len());
        let mut events = HashSet::new();
        for tell in TELLS {
            // The menu of the tray hears it too.
            assert!(
                tell.id.starts_with("menu-") && ids.insert(tell.id),
                "{tell:?}"
            );
            assert!(
                tell.event.starts_with("solum:") && events.insert(tell.event),
                "{tell:?}"
            );
            let used = MENU
                .iter()
                .flat_map(|group| group.entries)
                .filter(|entry| matches!(entry, Entry::Tell(shown, _) if *shown == tell));
            assert_eq!(used.count(), 1, "{tell:?}");
        }
        assert_eq!(SETTINGS.key, Some("CmdOrCtrl+,"));
        assert!(!NOTE.front && SETTINGS.front && HELP.front && SHORTCUTS.front && UPDATES.front);
    }

    #[test]
    fn the_window_listens_to_every_event() {
        let page = [
            include_str!("../../src/App.tsx"),
            include_str!("../../src/nativeMenu.ts"),
            include_str!("../../src/components/SettingsModal.tsx"),
        ]
        .join("\n");
        for tell in TELLS {
            assert!(page.contains(&format!("'{}'", tell.event)), "{tell:?}");
        }
    }
}
