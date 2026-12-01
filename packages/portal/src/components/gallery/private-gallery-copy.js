import { copyFor } from "astro-contracts/locales";

/**
 * The words of the private gallery as its visitor sees it
 * (`PrivatePortalCapture`, `PrivatePortalGate`). The French wording is fixed
 * to the character; the other languages say the same thing in the register
 * of their catalogue. The labels of a capture's detail (« Matériel », « Pose
 * totale », « Qualité du ciel », « Bortle 4 ») are the tab « Captures »'s
 * own (`captures-copy.js`), read by the page.
 *
 * The line « N captures, newest first » is gone: the list under the title is
 * the public gallery's, and says « N / N captures » itself
 * (`galleryCaptures` of the message catalogues).
 */
const fr = {
  defaultTitle: "Galerie privée",
  intro: "Votre galerie privée",
  changeWho: "Changer qui peut la voir",
  sharedWithYou: "Partagée avec vous",
  viewerByAddress: "Vous la voyez parce que vous avez son adresse.",
  viewerInvited: "Vous la voyez parce que son auteur vous y a donné accès.",
  stop: ".",
  by: (name) => `par ${name}`,
  empty: "Aucune capture dans cette galerie pour l’instant.",
  notFoundTitle: "Cette galerie n’existe pas ou n’est plus partagée.",
  night: "Nuit",
};

const en = {
  defaultTitle: "Private gallery",
  intro: "Your private gallery",
  changeWho: "Change who can see it",
  sharedWithYou: "Shared with you",
  viewerByAddress: "You see it because you have its address.",
  viewerInvited: "You see it because its author gave you access.",
  stop: ".",
  by: (name) => `by ${name}`,
  empty: "No captures in this gallery yet.",
  notFoundTitle: "This gallery does not exist or is no longer shared.",
  night: "Night",
};

const ja = {
  defaultTitle: "プライベートギャラリー",
  intro: "自分のプライベートギャラリー",
  changeWho: "閲覧できる人を変更",
  sharedWithYou: "共有されたギャラリー",
  viewerByAddress: "アドレスをお持ちのため、閲覧できます。",
  viewerInvited: "作者からアクセスを許可されたため、閲覧できます。",
  stop: "。",
  by: (name) => `撮影：${name}`,
  empty: "このギャラリーにはまだキャプチャがありません。",
  notFoundTitle: "このギャラリーは存在しないか、共有が終了しています。",
  night: "夜",
};

const de = {
  defaultTitle: "Private Galerie",
  intro: "Deine private Galerie",
  changeWho: "Ändern, wer sie sehen kann",
  sharedWithYou: "Mit dir geteilt",
  viewerByAddress: "Du siehst sie, weil du ihre Adresse hast.",
  viewerInvited: "Du siehst sie, weil ihr Autor dir Zugang gegeben hat.",
  stop: ".",
  by: (name) => `von ${name}`,
  empty: "Noch keine Aufnahmen in dieser Galerie.",
  notFoundTitle: "Diese Galerie existiert nicht oder wird nicht mehr geteilt.",
  night: "Nacht",
};

const es = {
  defaultTitle: "Galería privada",
  intro: "Tu galería privada",
  changeWho: "Cambiar quién puede verla",
  sharedWithYou: "Compartida contigo",
  viewerByAddress: "La ves porque tienes su dirección.",
  viewerInvited: "La ves porque su autor te dio acceso.",
  stop: ".",
  by: (name) => `por ${name}`,
  empty: "Todavía no hay capturas en esta galería.",
  notFoundTitle: "Esta galería no existe o ya no se comparte.",
  night: "Noche",
};

const it = {
  defaultTitle: "Galleria privata",
  intro: "La tua galleria privata",
  changeWho: "Cambia chi può vederla",
  sharedWithYou: "Condivisa con te",
  viewerByAddress: "La vedi perché hai il suo indirizzo.",
  viewerInvited: "La vedi perché il suo autore ti ha dato accesso.",
  stop: ".",
  by: (name) => `di ${name}`,
  empty: "Ancora nessuna ripresa in questa galleria.",
  notFoundTitle: "Questa galleria non esiste o non è più condivisa.",
  night: "Notte",
};

const ptBR = {
  defaultTitle: "Galeria privada",
  intro: "Sua galeria privada",
  changeWho: "Alterar quem pode vê-la",
  sharedWithYou: "Compartilhada com você",
  viewerByAddress: "Você a vê porque tem o endereço dela.",
  viewerInvited: "Você a vê porque o autor deu acesso a você.",
  stop: ".",
  by: (name) => `por ${name}`,
  empty: "Ainda não há capturas nesta galeria.",
  notFoundTitle: "Esta galeria não existe ou não está mais compartilhada.",
  night: "Noite",
};

const zhHans = {
  defaultTitle: "私人图库",
  intro: "你的私人图库",
  changeWho: "更改谁可以查看",
  sharedWithYou: "与你共享",
  viewerByAddress: "你能看到它，是因为你有它的地址。",
  viewerInvited: "你能看到它，是因为作者授予了你访问权限。",
  stop: "。",
  by: (name) => `作者：${name}`,
  empty: "此图库中还没有作品。",
  notFoundTitle: "此图库不存在或已不再共享。",
  night: "夜晚",
};

const zhHant = {
  defaultTitle: "私人圖庫",
  intro: "你的私人圖庫",
  changeWho: "變更誰可以查看",
  sharedWithYou: "與你分享",
  viewerByAddress: "你能看到它，是因為你有它的地址。",
  viewerInvited: "你能看到它，是因為作者已授權你存取。",
  stop: "。",
  by: (name) => `作者：${name}`,
  empty: "此圖庫中還沒有影像。",
  notFoundTitle: "此圖庫不存在或已不再分享。",
  night: "夜晚",
};

const ru = {
  defaultTitle: "Закрытая галерея",
  intro: "Ваша закрытая галерея",
  changeWho: "Изменить, кто может её видеть",
  sharedWithYou: "Открыта для вас",
  viewerByAddress: "Вы видите её, потому что у вас есть её адрес.",
  viewerInvited: "Вы видите её, потому что автор дал вам доступ.",
  stop: ".",
  by: (name) => `автор: ${name}`,
  empty: "В этой галерее пока нет снимков.",
  notFoundTitle: "Этой галереи не существует, или она больше не открыта.",
  night: "Ночь",
};

export const privateGalleryCopy = {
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

/** The gallery's words in `locale` (English where a language lacks them). */
export const privateGalleryCopyFor = (locale) =>
  copyFor(privateGalleryCopy, locale, "private-gallery-copy");
