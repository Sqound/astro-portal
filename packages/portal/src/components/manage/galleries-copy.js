import { copyFor } from "astro-contracts/locales";
import { hostedCopy } from "./hosted-copy.js";

/**
 * The words of « Galeries privées » of « Mon espace » (the list of a space's
 * galleries, a gallery's screen, the choice of its captures, the zone
 * « Galeries » of a capture's page and « Ajouter à une galerie »). The
 * French wording is fixed to the character, with a no-break space before
 * « : » and « ? » (`scripts/french-typography.mjs`); the other languages say the same
 * thing in the register of their catalogue (German, Spanish and Italian
 * address the person with « du », « tú », « tu »). The modes keep the words
 * of `portal-copy.js`.
 *
 * A service that sells adds its own words through `hosted-copy.js`
 * (`galleryLimitLine`, the line of a space at its one gallery, naming the
 * offer; `subscriptionBadge`).
 */
const plural = (n, one, many) => (n === 1 ? one : many);

const fr = {
  title: "Galeries privées",
  help: "Chaque galerie a son nom, son contenu et son adresse. Vous choisissez qui peut la voir.",
  newGallery: "Nouvelle galerie",
  unlimited: "Vous pouvez créer autant de galeries que vous voulez.",
  limitReached: "Votre espace compte autant de galeries qu’il le peut.",
  allName: "Toutes mes captures",
  allSub: "Automatique : vos captures, privées et publiques",
  unnamed: "Galerie sans nom",
  count: (n) => `${n} ${n > 1 ? "captures" : "capture"}`,
  copyAddress: "Copier l’adresse",
  edit: "Modifier",
  suspended:
    "Suspendue : personne ne la voit tant que votre espace compte plus de galeries que son offre n’en permet. Rien n’est supprimé.",
  loading: "Chargement de vos galeries…",
  loadFailed: "Vos galeries n’ont pas pu être lues. Réessayez plus tard.",
  changeFailed: "La galerie n’a pas pu être modifiée. Réessayez plus tard.",
  retry: "Réessayer",
  back: "Toutes les galeries",
  editTitle: "Modifier la galerie",
  newTitle: "Nouvelle galerie",
  nameLabel: "Nom de la galerie",
  nameHelp: "Le titre que voient les personnes qui l’ouvrent.",
  defaultNameHelp:
    "Le titre que voient les personnes qui l’ouvrent. Vide : « Galerie privée ».",
  nameRequired: "Donnez un nom à la galerie.",
  contentTitle: "Que contient cette galerie ?",
  contentAll: "Toutes mes captures",
  contentAllHelp: "Les captures futures y entrent aussi, privées et publiques.",
  contentSel: "Une sélection",
  contentSelHelp:
    "Seules les captures que vous choisissez. Une capture peut être dans plusieurs galeries.",
  mainName: "Galerie principale",
  noteAllLink:
    "Les personnes qui ont l’adresse de cette galerie voient toutes vos captures finalisées, y compris celles marquées « Privée ». « Privée » ou « Publique » ne règle que la galerie publique.",
  noteAllInvited:
    "Les personnes que vous invitez voient toutes vos captures finalisées, y compris celles marquées « Privée ». « Privée » ou « Publique » ne règle que la galerie publique.",
  noteSelLink:
    "Les personnes qui ont l’adresse de cette galerie ne voient que les captures que vous avez choisies, qu’elles soient marquées « Privée » ou « Publique ». « Privée » ou « Publique » ne règle que la galerie publique.",
  noteSelInvited:
    "Les personnes que vous invitez ne voient que les captures que vous avez choisies, qu’elles soient marquées « Privée » ou « Publique ». « Privée » ou « Publique » ne règle que la galerie publique.",
  chooseCaptures: "Choisir les captures",
  chosen: (n) =>
    n === 0
      ? "Aucune capture choisie"
      : `${n} ${n > 1 ? "captures choisies" : "capture choisie"}`,
  save: "Enregistrer",
  create: "Créer la galerie",
  deleteGallery: "Supprimer la galerie",
  deleteNote: "Les captures ne sont pas supprimées.",
  deleteTitle: (name) => `Supprimer « ${name} » ?`,
  deleteBody:
    "La galerie et son adresse disparaissent tout de suite. Vos captures restent, dans Captures et dans vos autres galeries.",
  linkHelpSelection:
    "Toute personne qui a l’adresse voit les captures de cette galerie.",
  linkBodySelection:
    "Toute personne qui a l’adresse verra les captures de cette galerie, privées et publiques.",
  chooseTitle: (name) => `${name} : choisir les captures`,
  chooseHelp: "Cochez les captures de cette galerie.",
  chooseHelpOpen:
    "Une galerie ouverte sur votre page ne montre que les captures publiques.",
  chosenCount: (n) => `${n} ${n > 1 ? "choisies" : "choisie"}`,
  chosenOf: (total) => `sur ${total} ${total > 1 ? "captures" : "capture"}`,
  saveChoice: "Enregistrer le choix",
  cancel: "Annuler",
  close: "Fermer",
  addToGallery: "Ajouter à une galerie",
  zoneTitle: "Galeries",
  zoneNone: "Cette capture n’est dans aucune galerie choisie.",
  sheetBody: "Choisissez les galeries qui doivent contenir cette capture.",
  sheetBodyMany: (n) =>
    n > 1
      ? `Choisissez les galeries où ajouter les ${n} captures choisies.`
      : "Choisissez les galeries où ajouter la capture choisie.",
  sheetPrivate:
    "Cette capture est privée : elle ne s’affichera pas dans une galerie ouverte sur votre page.",
  sheetNone: "Vous n’avez pas encore de galerie de sélection.",
  sheetAdd: "Ajouter",
};

const en = {
  title: "Private galleries",
  help: "Each gallery has its own name, content and address. You choose who can see it.",
  newGallery: "New gallery",
  unlimited: "You can create as many galleries as you like.",
  limitReached: "Your space has as many galleries as it can hold.",
  allName: "All my captures",
  allSub: "Automatic: your captures, private and public",
  unnamed: "Unnamed gallery",
  count: (n) => `${n} ${plural(n, "capture", "captures")}`,
  copyAddress: "Copy address",
  edit: "Edit",
  suspended:
    "Suspended: nobody sees it while your space has more galleries than its offer allows. Nothing is deleted.",
  loading: "Loading your galleries…",
  loadFailed: "Your galleries could not be read. Try again later.",
  changeFailed: "The gallery could not be changed. Try again later.",
  retry: "Try again",
  back: "All galleries",
  editTitle: "Edit the gallery",
  newTitle: "New gallery",
  nameLabel: "Gallery name",
  nameHelp: "The title people see when they open it.",
  defaultNameHelp:
    "The title people see when they open it. Empty: “Private gallery”.",
  nameRequired: "Give the gallery a name.",
  contentTitle: "What does this gallery contain?",
  contentAll: "All my captures",
  contentAllHelp: "Future captures join it too, private and public.",
  contentSel: "A selection",
  contentSelHelp:
    "Only the captures you choose. A capture can be in several galleries.",
  mainName: "Main gallery",
  noteAllLink:
    "People who have this gallery’s address see all your finalized captures, including those marked “Private”. “Private” or “Public” only sets the public gallery.",
  noteAllInvited:
    "People you invite see all your finalized captures, including those marked “Private”. “Private” or “Public” only sets the public gallery.",
  noteSelLink:
    "People who have this gallery’s address see only the captures you chose, whether marked “Private” or “Public”. “Private” or “Public” only sets the public gallery.",
  noteSelInvited:
    "People you invite see only the captures you chose, whether marked “Private” or “Public”. “Private” or “Public” only sets the public gallery.",
  chooseCaptures: "Choose the captures",
  chosen: (n) =>
    n === 0
      ? "No capture chosen"
      : `${n} ${plural(n, "capture", "captures")} chosen`,
  save: "Save",
  create: "Create the gallery",
  deleteGallery: "Delete the gallery",
  deleteNote: "The captures are not deleted.",
  deleteTitle: (name) => `Delete “${name}”?`,
  deleteBody:
    "The gallery and its address go at once. Your captures stay, in Captures and in your other galleries.",
  linkHelpSelection:
    "Anyone who has the address sees the captures of this gallery.",
  linkBodySelection:
    "Anyone who has the address will see the captures of this gallery, private and public.",
  chooseTitle: (name) => `${name}: choose the captures`,
  chooseHelp: "Tick the captures of this gallery.",
  chooseHelpOpen: "A gallery open on your page only shows public captures.",
  chosenCount: (n) => `${n} chosen`,
  chosenOf: (total) => `of ${total} ${plural(total, "capture", "captures")}`,
  saveChoice: "Save the choice",
  cancel: "Cancel",
  close: "Close",
  addToGallery: "Add to a gallery",
  zoneTitle: "Galleries",
  zoneNone: "This capture is in none of your chosen galleries.",
  sheetBody: "Choose the galleries that should contain this capture.",
  sheetBodyMany: (n) =>
    n > 1
      ? `Choose the galleries to add the ${n} chosen captures to.`
      : "Choose the galleries to add the chosen capture to.",
  sheetPrivate:
    "This capture is private: it will not show in a gallery open on your page.",
  sheetNone: "You have no selection gallery yet.",
  sheetAdd: "Add",
};

const ja = {
  title: "プライベートギャラリー",
  help: "ギャラリーごとに名前、内容、アドレスがあります。見られる人を選べます。",
  newGallery: "新しいギャラリー",
  unlimited: "ギャラリーはいくつでも作成できます。",
  limitReached: "このスペースで作成できるギャラリーの数に達しています。",
  allName: "すべてのキャプチャ",
  allSub: "自動：非公開と公開のすべてのキャプチャ",
  unnamed: "名前のないギャラリー",
  count: (n) => `${n} 件のキャプチャ`,
  copyAddress: "アドレスをコピー",
  edit: "編集",
  suspended:
    "一時停止中：スペースのギャラリー数がプランで使える数を超えている間は、誰も見られません。何も削除されません。",
  loading: "ギャラリーを読み込み中…",
  loadFailed:
    "ギャラリーを読み込めませんでした。しばらくしてからもう一度お試しください。",
  changeFailed:
    "ギャラリーを変更できませんでした。しばらくしてからもう一度お試しください。",
  retry: "再試行",
  back: "すべてのギャラリー",
  editTitle: "ギャラリーを編集",
  newTitle: "新しいギャラリー",
  nameLabel: "ギャラリーの名前",
  nameHelp: "ギャラリーを開いた人に表示されるタイトルです。",
  defaultNameHelp:
    "ギャラリーを開いた人に表示されるタイトルです。空欄の場合：「プライベートギャラリー」。",
  nameRequired: "ギャラリーに名前を付けてください。",
  contentTitle: "このギャラリーの内容",
  contentAll: "すべてのキャプチャ",
  contentAllHelp: "今後のキャプチャも、非公開と公開の両方が入ります。",
  contentSel: "選んだキャプチャ",
  contentSelHelp:
    "選んだキャプチャだけが入ります。1 つのキャプチャを複数のギャラリーに入れられます。",
  mainName: "メインギャラリー",
  noteAllLink:
    "このギャラリーのアドレスを知っている人には、「非公開」にしたものも含め、確定済みのすべてのキャプチャが見えます。「非公開」と「公開」の設定は公開ギャラリーにだけ関わります。",
  noteAllInvited:
    "招待した人には、「非公開」にしたものも含め、確定済みのすべてのキャプチャが見えます。「非公開」と「公開」の設定は公開ギャラリーにだけ関わります。",
  noteSelLink:
    "このギャラリーのアドレスを知っている人には、選んだキャプチャだけが見えます。「非公開」でも「公開」でも同じです。「非公開」と「公開」の設定は公開ギャラリーにだけ関わります。",
  noteSelInvited:
    "招待した人には、選んだキャプチャだけが見えます。「非公開」でも「公開」でも同じです。「非公開」と「公開」の設定は公開ギャラリーにだけ関わります。",
  chooseCaptures: "キャプチャを選ぶ",
  chosen: (n) =>
    n === 0 ? "キャプチャが選ばれていません" : `${n} 件のキャプチャを選択済み`,
  save: "保存",
  create: "ギャラリーを作成",
  deleteGallery: "ギャラリーを削除",
  deleteNote: "キャプチャは削除されません。",
  deleteTitle: (name) => `「${name}」を削除しますか？`,
  deleteBody:
    "ギャラリーとそのアドレスはすぐに消えます。キャプチャは「キャプチャ」とほかのギャラリーに残ります。",
  linkHelpSelection:
    "アドレスを知っている人は誰でも、このギャラリーのキャプチャを見られます。",
  linkBodySelection:
    "アドレスを知っている人は誰でも、このギャラリーの非公開と公開のキャプチャを見られるようになります。",
  chooseTitle: (name) => `${name}：キャプチャを選ぶ`,
  chooseHelp: "このギャラリーに入れるキャプチャにチェックを付けてください。",
  chooseHelpOpen:
    "自分のページで公開するギャラリーには、公開キャプチャだけが表示されます。",
  chosenCount: (n) => `${n} 件を選択`,
  chosenOf: (total) => `（全 ${total} 件）`,
  saveChoice: "選択を保存",
  cancel: "キャンセル",
  close: "閉じる",
  addToGallery: "ギャラリーに追加",
  zoneTitle: "ギャラリー",
  zoneNone:
    "このキャプチャは、選んで作ったギャラリーのどれにも入っていません。",
  sheetBody: "このキャプチャを入れるギャラリーを選んでください。",
  sheetBodyMany: (n) =>
    `選んだ ${n} 件のキャプチャを追加するギャラリーを選んでください。`,
  sheetPrivate:
    "このキャプチャは非公開のため、自分のページで公開するギャラリーには表示されません。",
  sheetNone: "選んだキャプチャで作ったギャラリーはまだありません。",
  sheetAdd: "追加",
};

const de = {
  title: "Private Galerien",
  help: "Jede Galerie hat ihren Namen, ihren Inhalt und ihre Adresse. Du entscheidest, wer sie sehen kann.",
  newGallery: "Neue Galerie",
  unlimited: "Du kannst so viele Galerien anlegen, wie du möchtest.",
  limitReached: "Dein Bereich hat so viele Galerien, wie er haben kann.",
  allName: "Alle meine Aufnahmen",
  allSub: "Automatisch: deine Aufnahmen, private und öffentliche",
  unnamed: "Galerie ohne Namen",
  count: (n) => `${n} ${plural(n, "Aufnahme", "Aufnahmen")}`,
  copyAddress: "Adresse kopieren",
  edit: "Bearbeiten",
  suspended:
    "Pausiert: Niemand sieht sie, solange dein Bereich mehr Galerien hat, als sein Angebot erlaubt. Nichts wird gelöscht.",
  loading: "Deine Galerien werden geladen…",
  loadFailed:
    "Deine Galerien konnten nicht gelesen werden. Versuche es später erneut.",
  changeFailed:
    "Die Galerie konnte nicht geändert werden. Versuche es später erneut.",
  retry: "Erneut versuchen",
  back: "Alle Galerien",
  editTitle: "Galerie bearbeiten",
  newTitle: "Neue Galerie",
  nameLabel: "Name der Galerie",
  nameHelp: "Der Titel, den die Personen sehen, die sie öffnen.",
  defaultNameHelp:
    "Der Titel, den die Personen sehen, die sie öffnen. Leer: „Private Galerie“.",
  nameRequired: "Gib der Galerie einen Namen.",
  contentTitle: "Was enthält diese Galerie?",
  contentAll: "Alle meine Aufnahmen",
  contentAllHelp:
    "Künftige Aufnahmen kommen auch hinein, private und öffentliche.",
  contentSel: "Eine Auswahl",
  contentSelHelp:
    "Nur die Aufnahmen, die du auswählst. Eine Aufnahme kann in mehreren Galerien sein.",
  mainName: "Hauptgalerie",
  noteAllLink:
    "Wer die Adresse dieser Galerie hat, sieht alle deine fertiggestellten Aufnahmen, auch die als „Privat“ markierten. „Privat“ oder „Öffentlich“ betrifft nur die öffentliche Galerie.",
  noteAllInvited:
    "Wer von dir eingeladen ist, sieht alle deine fertiggestellten Aufnahmen, auch die als „Privat“ markierten. „Privat“ oder „Öffentlich“ betrifft nur die öffentliche Galerie.",
  noteSelLink:
    "Wer die Adresse dieser Galerie hat, sieht nur die Aufnahmen, die du ausgewählt hast, ob als „Privat“ oder „Öffentlich“ markiert. „Privat“ oder „Öffentlich“ betrifft nur die öffentliche Galerie.",
  noteSelInvited:
    "Wer von dir eingeladen ist, sieht nur die Aufnahmen, die du ausgewählt hast, ob als „Privat“ oder „Öffentlich“ markiert. „Privat“ oder „Öffentlich“ betrifft nur die öffentliche Galerie.",
  chooseCaptures: "Aufnahmen auswählen",
  chosen: (n) =>
    n === 0
      ? "Keine Aufnahme ausgewählt"
      : `${n} ${plural(n, "Aufnahme", "Aufnahmen")} ausgewählt`,
  save: "Speichern",
  create: "Galerie anlegen",
  deleteGallery: "Galerie löschen",
  deleteNote: "Die Aufnahmen werden nicht gelöscht.",
  deleteTitle: (name) => `„${name}“ löschen?`,
  deleteBody:
    "Die Galerie und ihre Adresse verschwinden sofort. Deine Aufnahmen bleiben, unter Aufnahmen und in deinen anderen Galerien.",
  linkHelpSelection: "Wer die Adresse hat, sieht die Aufnahmen dieser Galerie.",
  linkBodySelection:
    "Wer die Adresse hat, wird die Aufnahmen dieser Galerie sehen, private und öffentliche.",
  chooseTitle: (name) => `${name}: Aufnahmen auswählen`,
  chooseHelp: "Markiere die Aufnahmen dieser Galerie.",
  chooseHelpOpen:
    "Eine auf deiner Seite geöffnete Galerie zeigt nur öffentliche Aufnahmen.",
  chosenCount: (n) => `${n} ausgewählt`,
  chosenOf: (total) => `von ${total} ${plural(total, "Aufnahme", "Aufnahmen")}`,
  saveChoice: "Auswahl speichern",
  cancel: "Abbrechen",
  close: "Schließen",
  addToGallery: "Zu einer Galerie hinzufügen",
  zoneTitle: "Galerien",
  zoneNone: "Diese Aufnahme ist in keiner deiner Auswahlgalerien.",
  sheetBody: "Wähle die Galerien, die diese Aufnahme enthalten sollen.",
  sheetBodyMany: (n) =>
    n > 1
      ? `Wähle die Galerien, zu denen die ${n} ausgewählten Aufnahmen hinzukommen.`
      : "Wähle die Galerien, zu denen die ausgewählte Aufnahme hinzukommt.",
  sheetPrivate:
    "Diese Aufnahme ist privat: Sie erscheint nicht in einer auf deiner Seite geöffneten Galerie.",
  sheetNone: "Du hast noch keine Auswahlgalerie.",
  sheetAdd: "Hinzufügen",
};

const es = {
  title: "Galerías privadas",
  help: "Cada galería tiene su nombre, su contenido y su dirección. Tú eliges quién puede verla.",
  newGallery: "Nueva galería",
  unlimited: "Puedes crear tantas galerías como quieras.",
  limitReached: "Tu espacio tiene tantas galerías como puede tener.",
  allName: "Todas mis capturas",
  allSub: "Automática: tus capturas, privadas y públicas",
  unnamed: "Galería sin nombre",
  count: (n) => `${n} ${plural(n, "captura", "capturas")}`,
  copyAddress: "Copiar la dirección",
  edit: "Editar",
  suspended:
    "Suspendida: nadie la ve mientras tu espacio tenga más galerías de las que permite su oferta. No se borra nada.",
  loading: "Cargando tus galerías…",
  loadFailed: "No se han podido leer tus galerías. Inténtalo más tarde.",
  changeFailed: "No se ha podido cambiar la galería. Inténtalo más tarde.",
  retry: "Reintentar",
  back: "Todas las galerías",
  editTitle: "Editar la galería",
  newTitle: "Nueva galería",
  nameLabel: "Nombre de la galería",
  nameHelp: "El título que ven las personas que la abren.",
  defaultNameHelp:
    "El título que ven las personas que la abren. Vacío: «Galería privada».",
  nameRequired: "Ponle un nombre a la galería.",
  contentTitle: "¿Qué contiene esta galería?",
  contentAll: "Todas mis capturas",
  contentAllHelp: "Las capturas futuras también entran, privadas y públicas.",
  contentSel: "Una selección",
  contentSelHelp:
    "Solo las capturas que eliges. Una captura puede estar en varias galerías.",
  mainName: "Galería principal",
  noteAllLink:
    "Quien tiene la dirección de esta galería ve todas tus capturas finalizadas, también las marcadas como «Privada». «Privada» o «Pública» solo afecta a la galería pública.",
  noteAllInvited:
    "Las personas que invitas ven todas tus capturas finalizadas, también las marcadas como «Privada». «Privada» o «Pública» solo afecta a la galería pública.",
  noteSelLink:
    "Quien tiene la dirección de esta galería ve solo las capturas que has elegido, estén marcadas como «Privada» o «Pública». «Privada» o «Pública» solo afecta a la galería pública.",
  noteSelInvited:
    "Las personas que invitas ven solo las capturas que has elegido, estén marcadas como «Privada» o «Pública». «Privada» o «Pública» solo afecta a la galería pública.",
  chooseCaptures: "Elegir las capturas",
  chosen: (n) =>
    n === 0
      ? "Ninguna captura elegida"
      : `${n} ${plural(n, "captura elegida", "capturas elegidas")}`,
  save: "Guardar",
  create: "Crear la galería",
  deleteGallery: "Eliminar la galería",
  deleteNote: "Las capturas no se eliminan.",
  deleteTitle: (name) => `¿Eliminar «${name}»?`,
  deleteBody:
    "La galería y su dirección desaparecen enseguida. Tus capturas se quedan, en Capturas y en tus otras galerías.",
  linkHelpSelection:
    "Cualquier persona que tenga la dirección ve las capturas de esta galería.",
  linkBodySelection:
    "Cualquier persona que tenga la dirección verá las capturas de esta galería, privadas y públicas.",
  chooseTitle: (name) => `${name}: elegir las capturas`,
  chooseHelp: "Marca las capturas de esta galería.",
  chooseHelpOpen:
    "Una galería abierta en tu página solo muestra las capturas públicas.",
  chosenCount: (n) => `${n} ${plural(n, "elegida", "elegidas")}`,
  chosenOf: (total) => `de ${total} ${plural(total, "captura", "capturas")}`,
  saveChoice: "Guardar la elección",
  cancel: "Cancelar",
  close: "Cerrar",
  addToGallery: "Añadir a una galería",
  zoneTitle: "Galerías",
  zoneNone: "Esta captura no está en ninguna de tus galerías de selección.",
  sheetBody: "Elige las galerías que deben contener esta captura.",
  sheetBodyMany: (n) =>
    n > 1
      ? `Elige las galerías a las que añadir las ${n} capturas elegidas.`
      : "Elige las galerías a las que añadir la captura elegida.",
  sheetPrivate:
    "Esta captura es privada: no se mostrará en una galería abierta en tu página.",
  sheetNone: "Todavía no tienes ninguna galería de selección.",
  sheetAdd: "Añadir",
};

const it = {
  title: "Gallerie private",
  help: "Ogni galleria ha il suo nome, il suo contenuto e il suo indirizzo. Scegli tu chi può vederla.",
  newGallery: "Nuova galleria",
  unlimited: "Puoi creare tutte le gallerie che vuoi.",
  limitReached: "Il tuo spazio ha tutte le gallerie che può avere.",
  allName: "Tutte le mie riprese",
  allSub: "Automatica: le tue riprese, private e pubbliche",
  unnamed: "Galleria senza nome",
  count: (n) => `${n} ${plural(n, "ripresa", "riprese")}`,
  copyAddress: "Copiare l’indirizzo",
  edit: "Modificare",
  suspended:
    "Sospesa: nessuno la vede finché il tuo spazio ha più gallerie di quante ne consenta la sua offerta. Non viene eliminato nulla.",
  loading: "Caricamento delle tue gallerie…",
  loadFailed:
    "Non è stato possibile leggere le tue gallerie. Riprova più tardi.",
  changeFailed:
    "Non è stato possibile modificare la galleria. Riprova più tardi.",
  retry: "Riprova",
  back: "Tutte le gallerie",
  editTitle: "Modificare la galleria",
  newTitle: "Nuova galleria",
  nameLabel: "Nome della galleria",
  nameHelp: "Il titolo che vedono le persone che la aprono.",
  defaultNameHelp:
    "Il titolo che vedono le persone che la aprono. Vuoto: «Galleria privata».",
  nameRequired: "Dai un nome alla galleria.",
  contentTitle: "Che cosa contiene questa galleria?",
  contentAll: "Tutte le mie riprese",
  contentAllHelp: "Anche le riprese future ci entrano, private e pubbliche.",
  contentSel: "Una selezione",
  contentSelHelp:
    "Solo le riprese che scegli. Una ripresa può stare in più gallerie.",
  mainName: "Galleria principale",
  noteAllLink:
    "Chi ha l’indirizzo di questa galleria vede tutte le tue riprese finalizzate, comprese quelle contrassegnate come «Privata». «Privata» o «Pubblica» riguarda solo la galleria pubblica.",
  noteAllInvited:
    "Le persone che inviti vedono tutte le tue riprese finalizzate, comprese quelle contrassegnate come «Privata». «Privata» o «Pubblica» riguarda solo la galleria pubblica.",
  noteSelLink:
    "Chi ha l’indirizzo di questa galleria vede solo le riprese che hai scelto, siano contrassegnate come «Privata» o «Pubblica». «Privata» o «Pubblica» riguarda solo la galleria pubblica.",
  noteSelInvited:
    "Le persone che inviti vedono solo le riprese che hai scelto, siano contrassegnate come «Privata» o «Pubblica». «Privata» o «Pubblica» riguarda solo la galleria pubblica.",
  chooseCaptures: "Scegliere le riprese",
  chosen: (n) =>
    n === 0
      ? "Nessuna ripresa scelta"
      : `${n} ${plural(n, "ripresa scelta", "riprese scelte")}`,
  save: "Salvare",
  create: "Creare la galleria",
  deleteGallery: "Eliminare la galleria",
  deleteNote: "Le riprese non vengono eliminate.",
  deleteTitle: (name) => `Eliminare «${name}»?`,
  deleteBody:
    "La galleria e il suo indirizzo spariscono subito. Le tue riprese restano, in Riprese e nelle tue altre gallerie.",
  linkHelpSelection:
    "Chiunque abbia l’indirizzo vede le riprese di questa galleria.",
  linkBodySelection:
    "Chiunque abbia l’indirizzo vedrà le riprese di questa galleria, private e pubbliche.",
  chooseTitle: (name) => `${name}: scegliere le riprese`,
  chooseHelp: "Seleziona le riprese di questa galleria.",
  chooseHelpOpen:
    "Una galleria aperta sulla tua pagina mostra solo le riprese pubbliche.",
  chosenCount: (n) => `${n} ${plural(n, "scelta", "scelte")}`,
  chosenOf: (total) => `su ${total} ${plural(total, "ripresa", "riprese")}`,
  saveChoice: "Salvare la scelta",
  cancel: "Annulla",
  close: "Chiudi",
  addToGallery: "Aggiungere a una galleria",
  zoneTitle: "Gallerie",
  zoneNone: "Questa ripresa non è in nessuna delle tue gallerie di selezione.",
  sheetBody: "Scegli le gallerie che devono contenere questa ripresa.",
  sheetBodyMany: (n) =>
    n > 1
      ? `Scegli le gallerie a cui aggiungere le ${n} riprese scelte.`
      : "Scegli le gallerie a cui aggiungere la ripresa scelta.",
  sheetPrivate:
    "Questa ripresa è privata: non apparirà in una galleria aperta sulla tua pagina.",
  sheetNone: "Non hai ancora una galleria di selezione.",
  sheetAdd: "Aggiungere",
};

const ptBR = {
  title: "Galerias privadas",
  help: "Cada galeria tem seu nome, seu conteúdo e seu endereço. Você escolhe quem pode vê-la.",
  newGallery: "Nova galeria",
  unlimited: "Você pode criar quantas galerias quiser.",
  limitReached: "Seu espaço já tem todas as galerias que pode ter.",
  allName: "Todas as minhas capturas",
  allSub: "Automática: suas capturas, privadas e públicas",
  unnamed: "Galeria sem nome",
  count: (n) => `${n} ${plural(n, "captura", "capturas")}`,
  copyAddress: "Copiar o endereço",
  edit: "Editar",
  suspended:
    "Suspensa: ninguém a vê enquanto seu espaço tiver mais galerias do que sua oferta permite. Nada é excluído.",
  loading: "Carregando suas galerias…",
  loadFailed: "Não foi possível ler suas galerias. Tente de novo mais tarde.",
  changeFailed: "Não foi possível alterar a galeria. Tente de novo mais tarde.",
  retry: "Tentar de novo",
  back: "Todas as galerias",
  editTitle: "Editar a galeria",
  newTitle: "Nova galeria",
  nameLabel: "Nome da galeria",
  nameHelp: "O título que as pessoas veem ao abri-la.",
  defaultNameHelp:
    "O título que as pessoas veem ao abri-la. Vazio: “Galeria privada”.",
  nameRequired: "Dê um nome à galeria.",
  contentTitle: "O que esta galeria contém?",
  contentAll: "Todas as minhas capturas",
  contentAllHelp: "As capturas futuras também entram, privadas e públicas.",
  contentSel: "Uma seleção",
  contentSelHelp:
    "Só as capturas que você escolhe. Uma captura pode estar em várias galerias.",
  mainName: "Galeria principal",
  noteAllLink:
    "Quem tem o endereço desta galeria vê todas as suas capturas finalizadas, inclusive as marcadas como “Privada”. “Privada” ou “Pública” só define a galeria pública.",
  noteAllInvited:
    "As pessoas que você convida veem todas as suas capturas finalizadas, inclusive as marcadas como “Privada”. “Privada” ou “Pública” só define a galeria pública.",
  noteSelLink:
    "Quem tem o endereço desta galeria vê só as capturas que você escolheu, estejam marcadas como “Privada” ou “Pública”. “Privada” ou “Pública” só define a galeria pública.",
  noteSelInvited:
    "As pessoas que você convida veem só as capturas que você escolheu, estejam marcadas como “Privada” ou “Pública”. “Privada” ou “Pública” só define a galeria pública.",
  chooseCaptures: "Escolher as capturas",
  chosen: (n) =>
    n === 0
      ? "Nenhuma captura escolhida"
      : `${n} ${plural(n, "captura escolhida", "capturas escolhidas")}`,
  save: "Salvar",
  create: "Criar a galeria",
  deleteGallery: "Excluir a galeria",
  deleteNote: "As capturas não são excluídas.",
  deleteTitle: (name) => `Excluir “${name}”?`,
  deleteBody:
    "A galeria e seu endereço somem na hora. Suas capturas ficam, em Capturas e nas suas outras galerias.",
  linkHelpSelection:
    "Qualquer pessoa que tenha o endereço vê as capturas desta galeria.",
  linkBodySelection:
    "Qualquer pessoa que tenha o endereço verá as capturas desta galeria, privadas e públicas.",
  chooseTitle: (name) => `${name}: escolher as capturas`,
  chooseHelp: "Marque as capturas desta galeria.",
  chooseHelpOpen:
    "Uma galeria aberta na sua página só mostra as capturas públicas.",
  chosenCount: (n) => `${n} ${plural(n, "escolhida", "escolhidas")}`,
  chosenOf: (total) => `de ${total} ${plural(total, "captura", "capturas")}`,
  saveChoice: "Salvar a escolha",
  cancel: "Cancelar",
  close: "Fechar",
  addToGallery: "Adicionar a uma galeria",
  zoneTitle: "Galerias",
  zoneNone: "Esta captura não está em nenhuma das suas galerias de seleção.",
  sheetBody: "Escolha as galerias que devem conter esta captura.",
  sheetBodyMany: (n) =>
    n > 1
      ? `Escolha as galerias às quais adicionar as ${n} capturas escolhidas.`
      : "Escolha as galerias às quais adicionar a captura escolhida.",
  sheetPrivate:
    "Esta captura é privada: ela não aparecerá em uma galeria aberta na sua página.",
  sheetNone: "Você ainda não tem uma galeria de seleção.",
  sheetAdd: "Adicionar",
};

const zhHans = {
  title: "私人图库",
  help: "每个图库都有自己的名称、内容和地址。由你决定谁可以查看。",
  newGallery: "新建图库",
  unlimited: "你可以创建任意数量的图库。",
  limitReached: "你的空间已达到可拥有的图库数量。",
  allName: "我的全部作品",
  allSub: "自动：你的私密和公开作品",
  unnamed: "未命名图库",
  count: (n) => `${n} 件作品`,
  copyAddress: "复制地址",
  edit: "编辑",
  suspended:
    "已暂停：在你的空间图库数量超出其方案允许的数量期间，任何人都看不到它。不会删除任何内容。",
  loading: "正在加载你的图库…",
  loadFailed: "无法读取你的图库。请稍后重试。",
  changeFailed: "无法修改图库。请稍后重试。",
  retry: "重试",
  back: "全部图库",
  editTitle: "编辑图库",
  newTitle: "新建图库",
  nameLabel: "图库名称",
  nameHelp: "打开图库的人看到的标题。",
  defaultNameHelp: "打开图库的人看到的标题。留空：“私人图库”。",
  nameRequired: "请为图库命名。",
  contentTitle: "此图库包含什么？",
  contentAll: "我的全部作品",
  contentAllHelp: "以后的作品也会加入，包括私密和公开作品。",
  contentSel: "精选",
  contentSelHelp: "只有你选择的作品。一件作品可以在多个图库中。",
  mainName: "主图库",
  noteAllLink:
    "拥有此图库地址的人，可以看到你所有已定稿的作品，包括标为“私密”的。“私密”或“公开”只决定公开图库。",
  noteAllInvited:
    "你邀请的人，可以看到你所有已定稿的作品，包括标为“私密”的。“私密”或“公开”只决定公开图库。",
  noteSelLink:
    "拥有此图库地址的人，只能看到你选择的作品，无论标为“私密”还是“公开”。“私密”或“公开”只决定公开图库。",
  noteSelInvited:
    "你邀请的人，只能看到你选择的作品，无论标为“私密”还是“公开”。“私密”或“公开”只决定公开图库。",
  chooseCaptures: "选择作品",
  chosen: (n) => (n === 0 ? "尚未选择作品" : `已选择 ${n} 件作品`),
  save: "保存",
  create: "创建图库",
  deleteGallery: "删除图库",
  deleteNote: "作品不会被删除。",
  deleteTitle: (name) => `删除“${name}”？`,
  deleteBody:
    "图库及其地址会立即消失。你的作品仍保留在“作品”和你的其他图库中。",
  linkHelpSelection: "任何拥有地址的人都能看到此图库的作品。",
  linkBodySelection: "任何拥有地址的人都将看到此图库的私密和公开作品。",
  chooseTitle: (name) => `${name}：选择作品`,
  chooseHelp: "勾选此图库的作品。",
  chooseHelpOpen: "在你的页面上公开的图库只显示公开作品。",
  chosenCount: (n) => `已选 ${n} 件`,
  chosenOf: (total) => `共 ${total} 件作品`,
  saveChoice: "保存选择",
  cancel: "取消",
  close: "关闭",
  addToGallery: "添加到图库",
  zoneTitle: "图库",
  zoneNone: "这件作品不在你的任何精选图库中。",
  sheetBody: "选择应包含这件作品的图库。",
  sheetBodyMany: (n) => `选择要添加这 ${n} 件已选作品的图库。`,
  sheetPrivate: "这件作品是私密的：它不会出现在你页面上公开的图库中。",
  sheetNone: "你还没有精选图库。",
  sheetAdd: "添加",
};

const zhHant = {
  title: "私人圖庫",
  help: "每個圖庫都有自己的名稱、內容和地址。由你決定誰可以查看。",
  newGallery: "新增圖庫",
  unlimited: "你可以建立任意數量的圖庫。",
  limitReached: "你的空間已達到可擁有的圖庫數量。",
  allName: "我的全部影像",
  allSub: "自動：你的私密與公開影像",
  unnamed: "未命名圖庫",
  count: (n) => `${n} 張影像`,
  copyAddress: "複製地址",
  edit: "編輯",
  suspended:
    "已暫停：在你的空間圖庫數量超出其方案允許的數量期間，任何人都看不到它。不會刪除任何內容。",
  loading: "正在載入你的圖庫…",
  loadFailed: "無法讀取你的圖庫。請稍後再試。",
  changeFailed: "無法修改圖庫。請稍後再試。",
  retry: "重試",
  back: "全部圖庫",
  editTitle: "編輯圖庫",
  newTitle: "新增圖庫",
  nameLabel: "圖庫名稱",
  nameHelp: "開啟圖庫的人看到的標題。",
  defaultNameHelp: "開啟圖庫的人看到的標題。留空：「私人圖庫」。",
  nameRequired: "請為圖庫命名。",
  contentTitle: "此圖庫包含什麼？",
  contentAll: "我的全部影像",
  contentAllHelp: "之後的影像也會加入，包括私密與公開影像。",
  contentSel: "精選",
  contentSelHelp: "只有你選擇的影像。一張影像可以在多個圖庫中。",
  mainName: "主圖庫",
  noteAllLink:
    "擁有此圖庫地址的人，可以看到你所有已定稿的影像，包括標為「私密」的。「私密」或「公開」只決定公開圖庫。",
  noteAllInvited:
    "你邀請的人，可以看到你所有已定稿的影像，包括標為「私密」的。「私密」或「公開」只決定公開圖庫。",
  noteSelLink:
    "擁有此圖庫地址的人，只能看到你選擇的影像，無論標為「私密」還是「公開」。「私密」或「公開」只決定公開圖庫。",
  noteSelInvited:
    "你邀請的人，只能看到你選擇的影像，無論標為「私密」還是「公開」。「私密」或「公開」只決定公開圖庫。",
  chooseCaptures: "選擇影像",
  chosen: (n) => (n === 0 ? "尚未選擇影像" : `已選擇 ${n} 張影像`),
  save: "儲存",
  create: "建立圖庫",
  deleteGallery: "刪除圖庫",
  deleteNote: "影像不會被刪除。",
  deleteTitle: (name) => `刪除「${name}」？`,
  deleteBody:
    "圖庫及其地址會立即消失。你的影像仍保留在「影像」和你的其他圖庫中。",
  linkHelpSelection: "任何擁有地址的人都能看到此圖庫的影像。",
  linkBodySelection: "任何擁有地址的人都將看到此圖庫的私密與公開影像。",
  chooseTitle: (name) => `${name}：選擇影像`,
  chooseHelp: "勾選此圖庫的影像。",
  chooseHelpOpen: "在你的頁面上公開的圖庫只顯示公開影像。",
  chosenCount: (n) => `已選 ${n} 張`,
  chosenOf: (total) => `共 ${total} 張影像`,
  saveChoice: "儲存選擇",
  cancel: "取消",
  close: "關閉",
  addToGallery: "加入圖庫",
  zoneTitle: "圖庫",
  zoneNone: "這張影像不在你的任何精選圖庫中。",
  sheetBody: "選擇應包含這張影像的圖庫。",
  sheetBodyMany: (n) => `選擇要加入這 ${n} 張已選影像的圖庫。`,
  sheetPrivate: "這張影像是私密的：它不會出現在你頁面上公開的圖庫中。",
  sheetNone: "你還沒有精選圖庫。",
  sheetAdd: "加入",
};

const ru = {
  title: "Закрытые галереи",
  help: "У каждой галереи своё название, содержимое и адрес. Вы выбираете, кто может её видеть.",
  newGallery: "Новая галерея",
  unlimited: "Вы можете создать сколько угодно галерей.",
  limitReached: "В вашем пространстве уже столько галерей, сколько возможно.",
  allName: "Все мои снимки",
  allSub: "Автоматически: ваши снимки, закрытые и публичные",
  unnamed: "Галерея без названия",
  count: (n) => `Снимков: ${n}`,
  copyAddress: "Копировать адрес",
  edit: "Изменить",
  suspended:
    "Приостановлена: её никто не видит, пока в вашем пространстве больше галерей, чем позволяет его предложение. Ничего не удаляется.",
  loading: "Загрузка ваших галерей…",
  loadFailed: "Не удалось прочитать ваши галереи. Повторите попытку позже.",
  changeFailed: "Не удалось изменить галерею. Повторите попытку позже.",
  retry: "Повторить",
  back: "Все галереи",
  editTitle: "Изменить галерею",
  newTitle: "Новая галерея",
  nameLabel: "Название галереи",
  nameHelp: "Заголовок, который видят те, кто её открывает.",
  defaultNameHelp:
    "Заголовок, который видят те, кто её открывает. Пусто: «Закрытая галерея».",
  nameRequired: "Дайте галерее название.",
  contentTitle: "Что содержит эта галерея?",
  contentAll: "Все мои снимки",
  contentAllHelp: "Будущие снимки тоже попадают в неё, закрытые и публичные.",
  contentSel: "Подборка",
  contentSelHelp:
    "Только выбранные вами снимки. Один снимок может быть в нескольких галереях.",
  mainName: "Основная галерея",
  noteAllLink:
    "Любой, у кого есть адрес этой галереи, видит все ваши завершённые снимки, в том числе помеченные как «Закрытый». «Закрытый» или «Публичный» определяет только публичную галерею.",
  noteAllInvited:
    "Приглашённые вами люди видят все ваши завершённые снимки, в том числе помеченные как «Закрытый». «Закрытый» или «Публичный» определяет только публичную галерею.",
  noteSelLink:
    "Любой, у кого есть адрес этой галереи, видит только выбранные вами снимки, помеченные как «Закрытый» или «Публичный». «Закрытый» или «Публичный» определяет только публичную галерею.",
  noteSelInvited:
    "Приглашённые вами люди видят только выбранные вами снимки, помеченные как «Закрытый» или «Публичный». «Закрытый» или «Публичный» определяет только публичную галерею.",
  chooseCaptures: "Выбрать снимки",
  chosen: (n) => (n === 0 ? "Снимки не выбраны" : `Выбрано снимков: ${n}`),
  save: "Сохранить",
  create: "Создать галерею",
  deleteGallery: "Удалить галерею",
  deleteNote: "Снимки не удаляются.",
  deleteTitle: (name) => `Удалить «${name}»?`,
  deleteBody:
    "Галерея и её адрес исчезнут сразу. Ваши снимки останутся в разделе «Снимки» и в других ваших галереях.",
  linkHelpSelection: "Любой, у кого есть адрес, видит снимки этой галереи.",
  linkBodySelection:
    "Любой, у кого есть адрес, увидит снимки этой галереи, закрытые и публичные.",
  chooseTitle: (name) => `${name}: выбор снимков`,
  chooseHelp: "Отметьте снимки этой галереи.",
  chooseHelpOpen:
    "Галерея, открытая на вашей странице, показывает только публичные снимки.",
  chosenCount: (n) => `Выбрано: ${n}`,
  chosenOf: (total) => `из ${total}`,
  saveChoice: "Сохранить выбор",
  cancel: "Отмена",
  close: "Закрыть",
  addToGallery: "Добавить в галерею",
  zoneTitle: "Галереи",
  zoneNone: "Этого снимка нет ни в одной из ваших подборок.",
  sheetBody: "Выберите галереи, в которых должен быть этот снимок.",
  sheetBodyMany: (n) =>
    `Выберите галереи, в которые добавить выбранные снимки (${n}).`,
  sheetPrivate:
    "Этот снимок закрытый: он не появится в галерее, открытой на вашей странице.",
  sheetNone: "У вас пока нет галереи-подборки.",
  sheetAdd: "Добавить",
};

export const galleriesCopy = {
  en: en,
  fr: fr,
  ja: ja,
  de: de,
  es: es,
  it: it,
  "pt-BR": ptBR,
  "zh-Hans": zhHans,
  "zh-Hant": zhHant,
  ru: ru,
};

/**
 * The words in `locale` (English where a language lacks them), with those a
 * service's composition registered for the tab (`hosted-copy.js`, table
 * `portal`).
 */
export const galleriesCopyFor = (locale) => ({
  ...copyFor(galleriesCopy, locale, "galleries-copy"),
  ...hostedCopy("portal", locale),
});
