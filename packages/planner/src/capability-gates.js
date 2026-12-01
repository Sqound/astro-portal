// What the web planner holds back for a person whose profile does not carry a
// capability: several plans, and the mosaics. A framing of a single field is
// the planner's own and is never held back. The planner is the product and is
// shown to everyone (`PlannerSurface`); what a profile does not carry is kept
// visible but held back HERE, inside it, with a sentence that says so.
// The sentence is the core's own,
// neutral one (`HELD_COPY`) unless a shell registered the words of its offers
// and the way to them at `planner.offers`.
//
// The screen is never the only barrier: the service refuses the same things
// by itself (`plan_limit_reached` on `PUT /api/plans` and `/v1/plans`,
// `capability_required` on the framing routes for a mosaic).
//
// Never held back, whatever the profile: the correctness of the plan and the
// protection of the equipment (the calculation of the night, the visibility
// of the targets, the mount-safety alerts). Nothing in this module reads them.
import {
  pendingPlanPermission,
  planStatusCountsTowardNight,
} from "portal/capabilities/provider.js";
import { copyFor } from "portal/locales.js";
import { planStatus } from "./planner.js";

/**
 * What a capability holds back, said without selling anything: the words of
 * the open core, for a server whose profile does not carry a capability and
 * that registered no offers (`planner.offers`). `planLimit` for a signed-in
 * person, `planLimitLocal` for a visitor, `mosaic` for the mosaics (the
 * greyed "Mosaïque" section of the framing settings, and a mosaic refused),
 * `multiNight` for the multi-night plans (`multi-night-access.js`),
 * `browserPlanHeld` for a plan of the browser the space had no room for.
 */
export const HELD_COPY = {
  fr: {
    planLimit:
      "Ce service n’autorise qu’un seul plan à la fois par nuit. Terminez ou supprimez le plan en cours pour en créer un autre.",
    planLimitLocal:
      "Plusieurs plans en même temps pour une même nuit ne sont pas disponibles avec ce service.",
    mosaic: "Les mosaïques ne sont pas disponibles avec ce profil de service.",
    multiNight:
      "Les plans multi-nuits ne sont pas disponibles avec ce profil de service.",
    browserPlanHeld:
      "Ce plan reste dans ce navigateur : il n’est pas dans votre espace.",
    planGuard:
      "Ce service ne synchronise pas plus de 1 000 plans en cours. Un plan de plus ne peut pas être créé ici.",
  },
  en: {
    planLimit:
      "This service allows one plan at a time per night. Finish or delete the current plan to create another.",
    planLimitLocal:
      "Several plans at once for the same night are not available with this service.",
    mosaic: "Mosaics are not available with this service profile.",
    multiNight:
      "Multi-night plans are not available with this service profile.",
    browserPlanHeld:
      "This plan stays in this browser: it is not in your space.",
    planGuard:
      "This service synchronizes no more than 1,000 pending plans. Another plan cannot be created here.",
  },
  ja: {
    planLimit:
      "このサービスでは、1晩に同時に持てるプランは1つです。別のプランを作るには、進行中のプランを終了するか削除してください。",
    planLimitLocal:
      "このサービスでは、同じ夜に複数のプランを同時に持つことはできません。",
    mosaic: "このサービスプロファイルでは、モザイクを利用できません。",
    multiNight:
      "このサービスプロファイルでは、複数夜のプランを利用できません。",
    browserPlanHeld:
      "このプランはこのブラウザーに残ります。スペースには入っていません。",
    planGuard:
      "このサービスで同期できる未実行のプランは1,000件までです。ここではプランを追加できません。",
  },
  de: {
    planLimit:
      "Dieser Dienst erlaubt nur einen Plan gleichzeitig pro Nacht. Schließe den laufenden Plan ab oder lösche ihn, um einen weiteren zu erstellen.",
    planLimitLocal:
      "Mehrere Pläne gleichzeitig für dieselbe Nacht sind mit diesem Dienst nicht verfügbar.",
    mosaic: "Mosaike sind mit diesem Dienstprofil nicht verfügbar.",
    multiNight: "Mehrnachtpläne sind mit diesem Dienstprofil nicht verfügbar.",
    browserPlanHeld:
      "Dieser Plan bleibt in diesem Browser: Er ist nicht in deinem Bereich.",
    planGuard:
      "Dieser Dienst synchronisiert höchstens 1.000 ausstehende Pläne. Ein weiterer Plan kann hier nicht erstellt werden.",
  },
  es: {
    planLimit:
      "Este servicio permite un solo plan a la vez por noche. Termina o elimina el plan en curso para crear otro.",
    planLimitLocal:
      "Varios planes a la vez para una misma noche no están disponibles con este servicio.",
    mosaic: "Los mosaicos no están disponibles con este perfil de servicio.",
    multiNight:
      "Los planes de varias noches no están disponibles con este perfil de servicio.",
    browserPlanHeld:
      "Este plan permanece en este navegador: no está en tu espacio.",
    planGuard:
      "Este servicio sincroniza como máximo 1.000 planes pendientes. No se puede crear un plan más aquí.",
  },
  it: {
    planLimit:
      "Questo servizio consente un solo piano alla volta per notte. Concludi o elimina il piano in corso per crearne un altro.",
    planLimitLocal:
      "Più piani contemporaneamente per la stessa notte non sono disponibili con questo servizio.",
    mosaic: "I mosaici non sono disponibili con questo profilo di servizio.",
    multiNight:
      "I piani su più notti non sono disponibili con questo profilo di servizio.",
    browserPlanHeld:
      "Questo piano resta in questo browser: non è nello spazio.",
    planGuard:
      "Questo servizio sincronizza al massimo 1.000 piani in attesa. Qui non è possibile creare un altro piano.",
  },
  "pt-BR": {
    planLimit:
      "Este serviço permite um plano por vez por noite. Conclua ou exclua o plano em andamento para criar outro.",
    planLimitLocal:
      "Vários planos ao mesmo tempo para a mesma noite não estão disponíveis com este serviço.",
    mosaic: "Os mosaicos não estão disponíveis com este perfil de serviço.",
    multiNight:
      "Planos de várias noites não estão disponíveis com este perfil de serviço.",
    browserPlanHeld:
      "Este plano permanece neste navegador: ele não está no seu espaço.",
    planGuard:
      "Este serviço sincroniza no máximo 1.000 planos pendentes. Não é possível criar mais um plano aqui.",
  },
  "zh-Hans": {
    planLimit:
      "此服务每晚同一时间只允许一个计划：结束或删除当前计划后即可创建另一个。",
    planLimitLocal: "此服务不支持同一夜晚同时有多个计划。",
    mosaic: "此服务配置不支持马赛克。",
    multiNight: "此服务配置不支持多夜计划。",
    browserPlanHeld: "此计划保留在此浏览器上：它不在你的空间中。",
    planGuard: "此服务最多同步1,000个待执行计划，无法在此再创建计划。",
  },
  "zh-Hant": {
    planLimit:
      "此服務每晚同一時間只允許一個計畫：結束或刪除目前的計畫後即可建立另一個。",
    planLimitLocal: "此服務不支援同一夜晚同時有多個計畫。",
    mosaic: "此服務設定檔不提供拼接功能。",
    multiNight: "此服務設定檔不支援多夜計畫。",
    browserPlanHeld: "此計畫保留在此瀏覽器上：它不在你的空間中。",
    planGuard: "此服務最多同步1,000個待執行計畫，無法在此再建立計畫。",
  },
  ru: {
    planLimit:
      "Этот сервис допускает только один план за раз на ночь. Завершите или удалите текущий план, чтобы создать другой.",
    planLimitLocal:
      "Несколько планов одновременно на одну ночь недоступны в этом сервисе.",
    mosaic: "Мозаики недоступны в этом профиле сервиса.",
    multiNight: "Планы на несколько ночей недоступны в этом профиле сервиса.",
    browserPlanHeld:
      "Этот план остаётся в этом браузере: его нет в вашем пространстве.",
    planGuard:
      "Этот сервис синхронизирует не более 1 000 ожидающих планов. Здесь нельзя создать ещё один план.",
  },
};

export const heldCopy = (locale) =>
  copyFor(HELD_COPY, locale, "capability-gates.HELD_COPY");

/**
 * The plans the rules of the offer look at. The internal plan of a guided
 * evening (`guidedEvening`) is outside the rule of one plan per night and the
 * numeric guard — it never counts and is never refused, as the service does
 * not count nor refuse it — so it is left out here, before the shared
 * `pendingPlanPermission` (whose contract is unchanged) is asked.
 */
export const ordinaryPlans = (plans) =>
  (plans || []).filter((plan) => plan?.guidedEvening !== true);

/**
 * The plans that count toward a limit: the pending ones. An executed, abandoned or archived plan is
 * history, never a slot — the same count the service makes
 * (`planStatusCountsTowardLimit`).
 */
export function pendingPlanCount(plans) {
  return ordinaryPlans(plans).filter((plan) => planStatus(plan) === "pending")
    .length;
}

const numeric = (value) => {
  const number = Number(value);
  return Number.isFinite(number) ? number : 0;
};

/** The numeric guard only; the per-night rule is checked separately. */
export function pendingPlanLimit(capabilities) {
  const limit = numeric(capabilities?.["sync.plan_limit"]);
  return limit >= 1 ? Math.floor(limit) : Infinity;
}

/**
 * Available guard slots, restricted to one for a held-back night. Only a plan
 * still planned or running holds a night (« one plan at a time for a
 * night », NIGHT-SEQ): a pending plan whose night was closed on a device
 * (`closedAs`, kept until its debriefing) frees it, as the service reads it.
 */
export const pendingPlanSlots = ({ capabilities, plans, date }) => {
  const guard = Math.max(
    0,
    pendingPlanLimit(capabilities) - pendingPlanCount(plans),
  );
  if (!date || capabilities?.["planner.multiple"] !== false) return guard;
  return Math.min(
    guard,
    ordinaryPlans(plans).some(
      (plan) =>
        planStatusCountsTowardNight(planStatus(plan), plan.closedAs) &&
        plan.date === date,
    )
      ? 0
      : 1,
  );
};

/**
 * One shared preflight for creation and a pending plan's date change. Each
 * plan's `closedAs` goes with it (NIGHT-SEQ-2): a plan closed on a phone and
 * not yet debriefed no longer holds its night on the web either.
 */
export function planCreationGate({
  capabilities,
  plans,
  signedIn,
  date,
  planId,
}) {
  const kind = pendingPlanPermission({
    capabilities,
    plans: ordinaryPlans(plans).map((plan) => ({
      ...plan,
      status: planStatus(plan),
      closedAs: plan.closedAs,
    })),
    date,
    planId,
  });
  return kind === "allowed"
    ? { allowed: true, refusal: null }
    : {
        allowed: false,
        refusal:
          kind === "guard"
            ? "planGuard"
            : signedIn
              ? "planLimit"
              : "planLimitLocal",
      };
}

/**
 * The mosaics (`planner.mosaic`), which the service also demands to write or
 * restore a mosaic framing. A framing of a single field never needs it, nor
 * do deleting or archiving a framing, exporting one and reading the library.
 */
export function mosaicGate({ capabilities }) {
  if (!capabilities) return { allowed: true, refusal: null };
  return capabilities["planner.mosaic"]
    ? { allowed: true, refusal: null }
    : { allowed: false, refusal: "mosaic" };
}

/**
 * Does writing `target` (a framing's saved target) need `planner.mosaic`? A
 * mosaic stores the sky surface it covers (`framing.mosaic`);
 * a framing of a single field does not, and is everyone's. The service asks
 * the same of a framing's payload (`isMosaicFramingPayload`).
 */
export function framingNeedsMosaic(target) {
  const mosaic = target?.framing?.mosaic;
  return Boolean(mosaic) && typeof mosaic === "object";
}

export function plannerGates({ capabilities, plans, signedIn, date, planId }) {
  return {
    planCreation: planCreationGate({
      capabilities,
      plans,
      signedIn,
      date,
      planId,
    }),
    mosaic: mosaicGate({ capabilities }),
  };
}

/** Would `next` hold more pending plans than `previous`? */
export const createsPendingPlan = (previous, next) =>
  pendingPlanCount(next) > pendingPlanCount(previous);
