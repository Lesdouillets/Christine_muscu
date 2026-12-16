// Logique de l'application. Phase 1 : squelette installable + saisie manuelle
// (section 5.2 de la spec) + écran séance (section 6). L'import photo et la
// correspondance IA (phases 4 et 5 du plan) ne sont pas encore construits.

let currentSessionId = null;

function todayIso() {
  return new Date().toISOString().slice(0, 10);
}

function formatDateFr(iso) {
  const d = new Date(iso + "T00:00:00");
  return d.toLocaleDateString("fr-FR", { day: "numeric", month: "short", year: "numeric" });
}

// Empile une entrée d'historique à chaque changement d'écran, pour que le
// geste de retour du téléphone (balayer du bord gauche vers la droite) ne
// ferme pas directement l'appli faute de mieux (voir l'écouteur "popstate"
// plus bas).
//
// Jusqu'au 16/12/2026 ce geste revenait toujours au menu principal (demande
// du 14/09/2026 : "ça ne doit pas la fermer mais revenir au menu principal").
// Christine a ensuite demandé l'inverse : "quand je fais un retour en arrière
// avec un swipe gauche, je dois revenir à la page précédente et non
// l'accueil". switchView() (juste l'affichage, sans toucher l'historique) a
// donc été séparé de goTo() (qui empile en plus une entrée) pour que
// popstate puisse rejouer l'écran précédent plutôt que de forcer le journal -
// le repli vers le journal ne sert plus que quand l'historique interne est
// épuisé (sinon le geste finirait par fermer l'appli).
function switchView(viewName) {
  document.querySelectorAll(".view").forEach((v) => v.classList.remove("active"));
  document.getElementById("view-" + viewName).classList.add("active");
  document.querySelectorAll(".navitem").forEach((n) => n.classList.remove("sel"));
  document.querySelectorAll(`.navitem[data-nav="${viewName}"]`).forEach((n) => n.classList.add("sel"));
  // Le minuteur de repos (voir plus bas) n'a de sens que sur l'écran séance -
  // on l'arrête en le quittant plutôt que de le laisser tourner en silence
  // sur un autre écran.
  if (viewName !== "session") stopRestTimer();
}

function currentViewName() {
  const el = document.querySelector(".view.active");
  return el ? el.id.replace("view-", "") : "journal";
}

function goTo(viewName) {
  switchView(viewName);
  history.pushState({ view: viewName }, "", location.pathname);
}

// ---------- Minuteur de repos automatique (benchmark concurrents du
// 16/12/2026, demande de Christine : présent chez Strong, Hevy, Jefit,
// FitNotes et StrongLifts, absent du carnet de muscu) ----------
//
// Démarre à chaque tour validé (poids ou ressenti enregistré, voir
// saveRound()) plutôt que dans une modale séparée : une barre persistante en
// haut de l'écran séance (voir index.html), au-dessus de la liste des
// exercices. La durée par défaut est globale (pas encore réglable par
// exercice comme le matériel) et se souvient du dernier réglage fait avec
// +15s/-15s d'une séance à l'autre.
const REST_TIMER_DEFAULT_KEY = "carnet-muscu-rest-timer-default";
let restTimerInterval = null;
let restTimerRemaining = 0;

function getRestTimerDefault() {
  const v = parseInt(localStorage.getItem(REST_TIMER_DEFAULT_KEY), 10);
  return Number.isFinite(v) && v > 0 ? v : 90;
}

function formatRestTime(totalSeconds) {
  const s = Math.max(0, totalSeconds);
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${m}:${String(r).padStart(2, "0")}`;
}

function updateRestTimerDisplay() {
  const el = document.getElementById("rest-timer-value");
  if (el) el.textContent = formatRestTime(restTimerRemaining);
}

function stopRestTimer() {
  if (restTimerInterval) clearInterval(restTimerInterval);
  restTimerInterval = null;
  const bar = document.getElementById("rest-timer-bar");
  if (bar) bar.hidden = true;
}

function startRestTimer() {
  const bar = document.getElementById("rest-timer-bar");
  if (!bar) return;
  if (restTimerInterval) clearInterval(restTimerInterval);
  restTimerRemaining = getRestTimerDefault();
  bar.hidden = false;
  updateRestTimerDisplay();
  restTimerInterval = setInterval(() => {
    restTimerRemaining--;
    updateRestTimerDisplay();
    if (restTimerRemaining <= 0) {
      // Vibration de fin de repos (silencieux si l'appareil/le navigateur ne
      // la supporte pas - pas de notification système, pour rester simple).
      if (navigator.vibrate) navigator.vibrate([200, 100, 200]);
      stopRestTimer();
    }
  }, 1000);
}

function wireRestTimerBar() {
  const bar = document.getElementById("rest-timer-bar");
  if (!bar || bar.dataset.wired) return;
  bar.dataset.wired = "1";
  document.getElementById("rest-timer-minus").addEventListener("click", () => {
    restTimerRemaining = Math.max(0, restTimerRemaining - 15);
    localStorage.setItem(REST_TIMER_DEFAULT_KEY, String(Math.max(15, restTimerRemaining)));
    updateRestTimerDisplay();
  });
  document.getElementById("rest-timer-plus").addEventListener("click", () => {
    restTimerRemaining += 15;
    localStorage.setItem(REST_TIMER_DEFAULT_KEY, String(restTimerRemaining));
    updateRestTimerDisplay();
  });
  document.getElementById("rest-timer-stop").addEventListener("click", () => stopRestTimer());
}

// ---------- Calculateur de plaques (benchmark concurrents du 16/12/2026,
// demande de Christine) ----------
//
// Jeu de plaques standard en kg (France/EU), du plus lourd au plus léger ;
// décomposition gloutonne du poids ajouté PAR CÔTÉ (le champ "added" ne
// concerne que les exercices à la barre - voir ex.type === "barre").
const PLATE_SET = [25, 20, 15, 10, 5, 2.5, 1.25];
function plateBreakdown(perSideKg) {
  let remaining = Math.round(perSideKg * 100) / 100;
  if (remaining <= 0) return null;
  const parts = [];
  for (const plate of PLATE_SET) {
    let count = 0;
    while (remaining >= plate - 0.001) {
      remaining -= plate;
      count++;
    }
    if (count > 0) parts.push(`${count}×${plate}`);
  }
  if (remaining > 0.01) {
    parts.push(`+${Math.round(remaining * 100) / 100} kg non disponible avec ce jeu de plaques`);
  }
  return parts.join(" + ");
}

// ---------- Record personnel mis en avant en direct (benchmark concurrents
// du 16/12/2026, demande de Christine) ----------
//
// Même calcul que computeRecordWeightLabel() plus haut, mais limité à UN
// exercice de bibliothèque donné (pas tous confondus) : plus parlant pour
// savoir si CE poids, sur CET exercice, bat ce qui a déjà été fait.
// `excludeExerciseSessionId`/`excludeRoundIndex` : le tour qu'on est en train
// de modifier (demande de Christine, benchmark concurrents du 16/12/2026,
// corrigé le 16/12/2026 - sans cette exclusion, re-toucher le poids d'un
// même tour déjà enregistré se battait contre sa PROPRE valeur précédente et
// déclenchait un "nouveau record" à chaque ajustement, même en baissant puis
// remontant légèrement un poids déjà saisi).
async function bestKnownWeightForLibraryExercise(libraryExerciseId, type, excludeExerciseSessionId, excludeRoundIndex) {
  if (!libraryExerciseId) return 0;
  const all = await Db.getAllExerciseSessions();
  let best = 0;
  for (const es of all) {
    if (es.libraryExerciseId !== libraryExerciseId) continue;
    (es.rounds || []).forEach((round, i) => {
      if (es.id === excludeExerciseSessionId && i === excludeRoundIndex) return;
      if (!round || !round.weight) return;
      const w = round.weight;
      const total = type === "barre" ? w.bar + w.added * 2 : w.perHand * 2;
      if (total > best) best = total;
    });
  }
  return best;
}

function showRecordBanner(container) {
  const banner = container.querySelector(".record-banner");
  if (!banner) return;
  banner.classList.add("show");
  clearTimeout(banner._hideTimer);
  banner._hideTimer = setTimeout(() => banner.classList.remove("show"), 4000);
}

// Traduit les mots anglais restés dans le nom des exercices du jeu de
// données (à la demande de Christine du 16/09/2026, mot par mot au fur et à
// mesure - "barbell"/"dumbbell" d'abord, puis "arm"/"leg"/"standing"/
// "bodyweight") - le nom lui-même reste modifiable ensuite au cas par cas
// depuis la fiche bibliothèque (bouton renommer), donc pas grave si la
// traduction mot à mot est parfois un peu littérale. La quasi-totalité des
// noms du jeu de données est en anglais (voir le reste du vocabulaire :
// curl, press, cable, row, squat, bench...) - cette liste ne couvre que les
// mots traduits jusqu'ici, pas l'ensemble.
const FRENCH_WORD_REPLACEMENTS = [
  [/\bdumbbell\b/gi, "haltère"],
  [/\bbarbell\b/gi, "barre"],
  [/\barms\b/gi, "bras"],
  [/\barm\b/gi, "bras"],
  [/\blegs\b/gi, "jambes"],
  [/\bleg\b/gi, "jambe"],
  [/\bstanding\b/gi, "debout"],
  [/\bbodyweight\b/gi, "poids du corps"],
];
function frenchizeEquipmentWords(name) {
  let result = name || "";
  for (const [pattern, replacement] of FRENCH_WORD_REPLACEMENTS) {
    result = result.replace(pattern, replacement);
  }
  return result;
}

// ---------- Import de la bibliothèque publique (phase 2) ----------
// Import unique, au premier lancement, du jeu de données accepté avec
// Christine (hasaneyldrm/exercises-dataset, cf. spec section 7). Les ids
// sont préfixés "ds-" pour ne jamais entrer en collision avec un exercice
// ajouté à la main (uid() ne produit jamais ce préfixe).
async function seedPublicLibraryIfNeeded() {
  const count = await Db.countLibraryExercises();
  if (count > 0) return;
  try {
    const res = await fetch("data/exercises-library.json");
    if (!res.ok) return;
    const data = await res.json();
    const records = data.map((e) => ({
      id: "ds-" + e.id,
      name: frenchizeEquipmentWords(e.name),
      // Classification initiale par le matériel brut du jeu de données (voir
      // classifyMaterialFromEquipment) plutôt que le champ "type" fourni tel
      // quel - celui-ci ne distinguait que barre/haltères/poids du corps,
      // sans câble/machine/kettlebell/banc.
      type: classifyMaterialFromEquipment(e),
      bodyPart: e.bodyPart,
      equipment: e.equipment,
      target: e.target,
      instructionsFr: e.instructionsFr,
      gif: e.gif ? { kind: "link", value: e.gif } : null,
    }));
    await Db.bulkAddLibraryExercises(records);
  } catch (err) {
    // Pas de réseau au premier lancement : l'app reste utilisable, la
    // bibliothèque publique sera importée dès qu'une connexion sera là.
  }
}

// Dictionnaire de synonymes écrit à la main (à la demande de Christine, ex.
// "hip thrust" caché dans le jeu de données sous "barbell lying lifting (on
// hip)"). Couvre les mouvements les plus courants, pas l'intégralité des
// 1324 exercices - complète le renommage manuel, ne le remplace pas.
// Clé : terme courant (français ou anglais) tel que Christine tape dans la
// recherche. Valeur : fragments du nom anglais du jeu de données à associer.
const SEARCH_SYNONYMS = {
  "hip thrust": ["lying lifting (on hip)", "glute bridge", "hip thrust"],
  "pont fessier": ["glute bridge"],
  "développé couché": ["bench press"],
  "développé militaire": ["overhead press", "military press", "shoulder press"],
  "développé épaules": ["overhead press", "shoulder press"],
  "soulevé de terre": ["deadlift"],
  "traction": ["pull-up", "pulldown", "pull up"],
  "tirage": ["row", "pulldown"],
  "rowing": ["row"],
  "presse à cuisses": ["leg press"],
  "presse jambes": ["leg press"],
  "extension mollets": ["calf raise"],
  "mollets": ["calf"],
  "élévations latérales": ["lateral raise"],
  "élévation latérale": ["lateral raise"],
  "curl biceps": ["biceps curl", "curl"],
  "curl": ["curl"],
  "extension triceps": ["triceps extension", "pushdown", "skullcrusher"],
  "gainage": ["plank"],
  "planche": ["plank"],
  "fentes": ["lunge"],
  "fente": ["lunge"],
  "pompes": ["push-up", "press up"],
  "pompe": ["push-up", "press up"],
  "abdos": ["sit-up", "crunch"],
  "crunch": ["crunch"],
  "dips": ["dip"],
  "haussements d'épaules": ["shrug"],
  "shrugs": ["shrug"],
  "squat bulgare": ["single leg split squat"],
  "moulinet": ["cable crossover", "cable fly"],
  "écarté couché": ["fly", "flye"],
  "écartés": ["fly", "flye"],
};

// Retire les accents ("développé" -> "developpe") pour que la recherche
// fonctionne même si le clavier du téléphone (ou l'autocorrection) les avale -
// bug constaté en testant : "developpe couche" sans accent ne trouvait rien.
function stripAccents(str) {
  return str.normalize("NFD").replace(/[̀-ͯ]/g, "");
}

// Termes du dictionnaire de synonymes qui s'appliquent à une requête déjà
// normalisée (accents retirés, minuscules) - factorisé ici car matchesSearch
// et searchRelevanceScore avaient chacune leur propre copie de cette boucle,
// ce qui faisait courir le risque de les faire diverger à la prochaine
// modification du dictionnaire. N'est consulté qu'à partir de 3 caractères,
// sinon une requête très courte ("e", "a"...) matche presque toutes les clés
// et noie la recherche sous des résultats sans rapport.
function synonymTermsFor(q) {
  if (q.length < 3) return [];
  const terms = [];
  for (const key in SEARCH_SYNONYMS) {
    const k = stripAccents(key);
    if (q.includes(k) || k.includes(q)) {
      for (const term of SEARCH_SYNONYMS[key]) terms.push(stripAccents(term));
    }
  }
  return terms;
}

// Une requête correspond si le nom contient directement le texte tapé, ou si
// la requête (ou le nom) correspond à une entrée du dictionnaire ci-dessus.
function matchesSearch(name, rawQ) {
  if (!rawQ) return true;
  const n = stripAccents(name.toLowerCase());
  const q = stripAccents(rawQ.toLowerCase());
  if (n.includes(q)) return true;
  return synonymTermsFor(q).some((term) => n.includes(term));
}

// Score de pertinence pour trier les résultats de recherche (à la demande de
// Christine du 13/09/2026 : "on tape fentes et il y a plein d'exercices où
// il n'y a pas écrit fente qui remontent" - avant ce correctif, les
// résultats matchesSearch() étaient toujours triés par ordre alphabétique,
// sans distinction entre une correspondance directe/exacte et une
// correspondance lointaine via le dictionnaire de synonymes noyée au milieu
// d'un nom à rallonge). Renvoie un nombre plus grand = plus pertinent, ou
// -1 si aucune correspondance (ne devrait pas arriver sur un résultat déjà
// filtré par matchesSearch, mais reste défensif).
function searchRelevanceScore(name, rawQ) {
  const n = stripAccents(name.toLowerCase());
  const q = stripAccents(rawQ.toLowerCase());
  if (!q) return 0;
  const wordBoundaryHas = (term) => new RegExp(`(^|[^a-z0-9])${term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}([^a-z0-9]|$)`).test(n);
  const rankFor = (term) => {
    if (!term || !n.includes(term)) return -1;
    if (n === term) return 4; // nom strictement identique au terme
    if (n.startsWith(term + " ")) return 3.5; // le nom commence par le terme
    if (wordBoundaryHas(term)) return 3; // le terme apparaît en entier ailleurs dans le nom
    return 1; // simple sous-chaîne (ex. "lunge" dans "lunges", peu probable ici mais defensif)
  };
  let best = rankFor(q);
  for (const term of synonymTermsFor(q)) {
    const r = rankFor(term);
    if (r > best) best = r;
  }
  return best;
}

// Trie une liste d'exercices par pertinence par rapport à la recherche tapée
// (correspondance la plus directe/simple d'abord, puis les noms les plus
// courts - un nom court qui contient le terme cherché lui est en général
// plus directement lié qu'un nom à rallonge combinant plusieurs mouvements),
// et à égalité par ordre alphabétique comme avant.
function sortByRelevance(results, rawQ) {
  const q = (rawQ || "").trim();
  if (!q) {
    results.sort((a, b) => a.name.localeCompare(b.name, "fr", { sensitivity: "base" }));
    return results;
  }
  results.sort((a, b) => {
    const ra = searchRelevanceScore(a.name, q);
    const rb = searchRelevanceScore(b.name, q);
    if (rb !== ra) return rb - ra;
    const wa = a.name.trim().split(/\s+/).length;
    const wb = b.name.trim().split(/\s+/).length;
    if (wa !== wb) return wa - wb;
    return a.name.localeCompare(b.name, "fr", { sensitivity: "base" });
  });
  return results;
}

function gifUrlOf(libEx) {
  if (!libEx || !libEx.gif) return null;
  return libEx.gif.value || null;
}

// ---------- Journal ----------

async function renderJournal(filterText) {
  const sessions = await Db.getAllSessions();
  const listEl = document.getElementById("session-list");
  listEl.innerHTML = "";

  let visibleSessions = sessions;
  if (filterText && filterText.trim()) {
    const q = filterText.trim().toLowerCase();
    const matches = [];
    for (const s of sessions) {
      const exs = await Db.getExerciseSessionsForSession(s.id);
      if (exs.some((e) => e.name.toLowerCase().includes(q))) matches.push(s);
    }
    visibleSessions = matches;
  }

  if (visibleSessions.length === 0) {
    const empty = document.createElement("div");
    empty.className = "empty-state";
    empty.textContent = filterText
      ? "Aucune séance ne correspond à cette recherche."
      : "Aucune séance pour l'instant. Touche le bouton + pour en ajouter une.";
    listEl.appendChild(empty);
  }

  for (const s of visibleSessions) {
    const exs = await Db.getExerciseSessionsForSession(s.id);
    const card = document.createElement("div");
    card.className = "session-card";
    // Demande de Christine (16/12/2026, suite aux maquettes) : on voit les
    // exercices d'une séance directement depuis l'accueil, sans avoir à
    // l'ouvrir - l'historique des séances faites reste affiché comme avant.
    //
    // Revue le 16/12/2026 ("ça fait fourre tout avec le nom des exos comme
    // ça") : la ligne de noms séparés par "·" faisait un pavé de texte qui
    // retombait sur 2 lignes de façon désordonnée. Remplacé par des petites
    // pastilles (une par exercice, tronquée si le nom est trop long), limitées
    // aux 3 premières + un badge "+N" pour le reste, pour garder une liste
    // nette plutôt qu'un mur de texte.
    const MAX_SHOWN_EXERCISES = 3;
    const shownNames = exs.slice(0, MAX_SHOWN_EXERCISES).map((e) => e.name);
    const extraCount = exs.length - shownNames.length;
    const exerciseChipsHtml = shownNames.map((n) => `<span class="chip session-exo-chip">${escapeHtml(n)}</span>`).join("")
      + (extraCount > 0 ? `<span class="chip session-exo-chip session-exo-more">+${extraCount}</span>` : "");
    card.innerHTML = `
      <button class="session-card-main">
        <div class="session-top">
          <span class="session-date">${formatDateFr(s.date)}</span>
          <span class="session-meta">${exs.length} exercice${exs.length > 1 ? "s" : ""}</span>
        </div>
        <div class="session-title">${escapeHtml(s.title)}</div>
        ${exs.length ? `<div class="session-exercises">${exerciseChipsHtml}</div>` : ""}
      </button>
      <button class="session-delete" title="Supprimer cette séance" aria-label="Supprimer cette séance">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 7h16M9 7V4h6v3m-9 0 1 13a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-13"/></svg>
      </button>
    `;
    card.querySelector(".session-card-main").addEventListener("click", () => openSession(s.id));
    card.querySelector(".session-delete").addEventListener("click", async (e) => {
      e.stopPropagation();
      if (!confirm(`Supprimer la séance « ${s.title} » du ${formatDateFr(s.date)} ? Cette action est définitive.`)) return;
      // Les exercices de cette séance ne seront plus "utilisés" une fois la
      // séance supprimée - il faut le savoir AVANT de supprimer (sinon plus
      // moyen de retrouver quels exercices étaient concernés).
      const affectedIds = (await Db.getExerciseSessionsForSession(s.id)).map((e) => e.libraryExerciseId).filter(Boolean);
      await Db.deleteSession(s.id);
      for (const id of new Set(affectedIds)) await recomputeLibraryUsageCount(id);
      await renderJournal(document.getElementById("journal-search").value);
    });
    listEl.appendChild(card);
  }

  // stats
  const total = sessions.length;
  const now = new Date();
  const thisMonth = sessions.filter((s) => {
    const d = new Date(s.date + "T00:00:00");
    return d.getMonth() === now.getMonth() && d.getFullYear() === now.getFullYear();
  }).length;
  document.getElementById("stat-total").textContent = total;
  document.getElementById("stat-month").textContent = thisMonth;
  document.getElementById("stat-record").textContent = await computeRecordWeightLabel(sessions);
}

// Record personnel (section 3 de la spec) : la charge totale la plus lourde
// jamais enregistrée, tous exercices à barre/haltères confondus.
async function computeRecordWeightLabel(sessions) {
  let best = 0;
  for (const s of sessions) {
    const exs = await Db.getExerciseSessionsForSession(s.id);
    for (const ex of exs) {
      if (ex.type !== "barre" && ex.type !== "halteres") continue;
      for (const round of ex.rounds || []) {
        // `ex.rounds[index] = {...}` (voir plus bas) écrit directement à un
        // index donné : si un tour plus loin est rempli avant un tour
        // antérieur (Christine peut ouvrir n'importe quel tour dans
        // l'accordéon, pas forcément dans l'ordre), les index sautés
        // restent des "trous" dans le tableau - un for...of les visite quand
        // même et donne `undefined`, contrairement à .some()/.forEach() qui
        // les ignorent. Sans ce garde-fou, `round.weight` plantait avec
        // "Cannot read properties of undefined (reading 'weight')" dès
        // qu'une séance comme ça était rendue (bug remonté par Christine le
        // 21/09/2026, au moment d'une synchro qui ramenait justement une
        // telle séance).
        if (!round) continue;
        const w = round.weight;
        if (!w) continue;
        const total = ex.type === "barre" ? w.bar + w.added * 2 : w.perHand * 2;
        if (total > best) best = total;
      }
    }
  }
  if (best === 0) return "—";
  const rounded = Math.round(best * 10) / 10;
  return `${rounded} kg`;
}

function escapeHtml(str) {
  const d = document.createElement("div");
  d.textContent = str;
  return d.innerHTML;
}

// Majuscule sur la première lettre seulement (pas sur chaque mot comme le
// text-transform:capitalize utilisé pour la bibliothèque) - à la demande de
// Christine du 14/09/2026 pour l'onglet progrès : les noms d'exercice du
// jeu de données sont en anglais et tout en minuscules ("dumbbell lunge"),
// elle veut juste "Dumbbell lunge", pas "Dumbbell Lunge".
function capitalizeFirst(str) {
  if (!str) return str;
  return str.charAt(0).toUpperCase() + str.slice(1);
}

// ---------- Nouvelle séance (formulaire) ----------

function openNewSessionForm() {
  document.getElementById("new-session-title").value = "Séance";
  document.getElementById("new-session-date").value = todayIso();
  document.getElementById("new-session-tours").value = 4;
  goTo("new-session");
}

function stepNewSessionTours(delta) {
  const input = document.getElementById("new-session-tours");
  const min = parseInt(input.min, 10) || 1;
  const max = parseInt(input.max, 10) || 10;
  const next = Math.min(max, Math.max(min, (parseInt(input.value, 10) || min) + delta));
  input.value = next;
}

async function createSession() {
  const title = document.getElementById("new-session-title").value.trim() || "Séance";
  const date = document.getElementById("new-session-date").value || todayIso();
  const tours = Math.max(1, parseInt(document.getElementById("new-session-tours").value, 10) || 1);
  const session = await Db.addSession({ date, title, tours });
  openSession(session.id);
}

// Recrée une nouvelle séance aujourd'hui avec les mêmes exercices qu'une
// séance existante (même titre, même nombre de tours, même ordre), mais sans
// aucun poids/ressenti enregistré - un vrai nouveau départ, pas une copie des
// anciennes valeurs. Pratique pour les routines qui reviennent (jambes, haut
// du corps...) sans tout re-chercher à chaque fois.
async function duplicateSession(sessionId) {
  const source = await Db.getSession(sessionId);
  if (!source) return;
  const sourceExs = await Db.getExerciseSessionsForSession(sessionId);
  const newSession = await Db.addSession({ date: todayIso(), title: source.title, tours: source.tours });
  for (const ex of sourceExs) {
    await Db.addExerciseSession({
      sessionId: newSession.id,
      libraryExerciseId: ex.libraryExerciseId,
      name: ex.name,
      type: ex.type,
      targetReps: ex.targetReps,
      order: ex.order,
      rounds: [],
    });
    if (ex.libraryExerciseId) await bumpLibraryUsage(ex.libraryExerciseId);
  }
  openSession(newSession.id);
}

// ---------- Écran séance ----------

async function openSession(sessionId) {
  currentSessionId = sessionId;
  const session = await Db.getSession(sessionId);
  document.getElementById("session-title-display").textContent = session.title;
  document.getElementById("session-date-display").textContent = formatDateFr(session.date);
  document.getElementById("session-tours-value").textContent = session.tours || 1;
  // Renommer une séance (à la demande de Christine) - même principe que le
  // renommage d'un exercice de bibliothèque : un crayon ouvre un champ
  // inline, pas de modale séparée.
  document.getElementById("session-rename-field").hidden = true;
  document.getElementById("session-rename-btn").onclick = () => {
    document.getElementById("session-rename-input").value = session.title;
    document.getElementById("session-rename-field").hidden = false;
    document.getElementById("session-rename-input").focus();
  };
  document.getElementById("session-rename-cancel").onclick = () => {
    document.getElementById("session-rename-field").hidden = true;
  };
  document.getElementById("session-rename-save").onclick = async () => {
    const newTitle = document.getElementById("session-rename-input").value.trim();
    if (!newTitle) return;
    session.title = newTitle;
    await Db.updateSession(session);
    document.getElementById("session-title-display").textContent = session.title;
    document.getElementById("session-rename-field").hidden = true;
    await renderJournal(document.getElementById("journal-search").value);
  };
  // Modifier la date d'une séance déjà enregistrée (demande de Christine du
  // 13/09/2026) - même principe inline que le renommage ci-dessus.
  document.getElementById("session-date-edit-field").hidden = true;
  document.getElementById("session-date-edit-btn").onclick = () => {
    document.getElementById("session-date-edit-input").value = session.date;
    document.getElementById("session-date-edit-field").hidden = false;
  };
  document.getElementById("session-date-edit-cancel").onclick = () => {
    document.getElementById("session-date-edit-field").hidden = true;
  };
  document.getElementById("session-date-edit-save").onclick = async () => {
    const newDate = document.getElementById("session-date-edit-input").value;
    if (!newDate) return;
    session.date = newDate;
    await Db.updateSession(session);
    document.getElementById("session-date-display").textContent = formatDateFr(session.date);
    document.getElementById("session-date-edit-field").hidden = true;
    await renderJournal(document.getElementById("journal-search").value);
  };
  await renderExerciseList();
  goTo("session");
}

// Change le nombre de tours d'une séance déjà créée (visible et modifiable
// depuis l'écran de la séance, pas seulement à la création) - à la demande
// de Christine. Les tours en trop ne sont pas rendus si on en retire, mais
// rien n'est supprimé en base : remonter le nombre les fait réapparaître.
async function stepSessionTours(delta) {
  const session = await Db.getSession(currentSessionId);
  if (!session) return;
  const next = Math.min(10, Math.max(1, (session.tours || 1) + delta));
  session.tours = next;
  await Db.updateSession(session);
  document.getElementById("session-tours-value").textContent = next;
  await renderExerciseList();
}

async function renderExerciseList() {
  const session = await Db.getSession(currentSessionId);
  const exs = await Db.getExerciseSessionsForSession(currentSessionId);
  const listEl = document.getElementById("exercise-list");
  listEl.innerHTML = "";

  for (const ex of exs) {
    const last = await Db.getLastExerciseSession(ex.libraryExerciseId, currentSessionId);
    listEl.appendChild(await buildExerciseCard(session, ex, last));
  }
}

function weightLabel(type, weight) {
  if (!weight) return "—";
  if (type === "barre") return `${weight.bar} kg + 2×${weight.added} (${weight.bar + weight.added * 2} kg)`;
  if (type === "halteres") return `${weight.perHand} kg / main`;
  return "—";
}

async function buildExerciseCard(session, ex, last) {
  const item = document.createElement("div");
  item.className = "acc-item";
  item.dataset.exerciseSessionId = ex.id;

  // Le nom est capté sur l'exerciseSession au moment de l'ajout à la séance
  // et ne bouge plus tout seul ; si l'exercice a depuis été renommé dans la
  // bibliothèque, on affiche le nom à jour (comme pour l'onglet Progrès).
  const libExForName = ex.libraryExerciseId ? await Db.getLibraryExercise(ex.libraryExerciseId) : null;
  const displayName = (libExForName && libExForName.name) || ex.name;

  const head = document.createElement("button");
  head.className = "acc-head";
  head.innerHTML = `
    <div class="acc-head-main">
      <span class="acc-name">${escapeHtml(displayName)}</span>
      <span class="acc-sub">${ex.targetReps} reps · ${typeLabel(ex.type)}</span>
    </div>
    <div class="acc-right">
      ${libExForName ? `
      <button type="button" class="lib-fav-btn acc-fav-btn${libExForName.favorite ? " on" : ""}" title="Marquer comme favori" aria-label="Marquer comme favori">
        <svg width="18" height="18" viewBox="0 0 24 24" fill="${libExForName.favorite ? "currentColor" : "none"}" stroke="currentColor" stroke-width="1.8"><path d="M12 2l3.09 6.26L22 9.27l-5 4.87 1.18 6.88L12 17.77l-6.18 3.25L7 14.14 2 9.27l6.91-1.01L12 2z"/></svg>
      </button>` : ""}
      <svg class="chevron" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M6 9l6 6 6-6"/></svg>
    </div>
  `;
  head.addEventListener("click", () => {
    const wasOpen = item.classList.contains("open");
    document.querySelectorAll(".acc-item.open").forEach((i) => i.classList.remove("open"));
    if (!wasOpen) item.classList.add("open");
  });
  // Favoris directement depuis la séance (à la demande de Christine) - agit
  // sur l'exercice de bibliothèque, comme le favori de la bibliothèque
  // elle-même : les deux se reflètent l'un l'autre.
  const favBtnInCard = head.querySelector(".acc-fav-btn");
  if (favBtnInCard && libExForName) {
    favBtnInCard.addEventListener("click", async (e) => {
      e.stopPropagation();
      libExForName.favorite = !libExForName.favorite;
      libExForName.updatedAt = Date.now();
      await Db.updateLibraryExercise(libExForName);
      favBtnInCard.classList.toggle("on", libExForName.favorite);
      favBtnInCard.querySelector("svg").setAttribute("fill", libExForName.favorite ? "currentColor" : "none");
    });
  }

  const panel = document.createElement("div");
  panel.className = "acc-panel";
  const body = document.createElement("div");
  body.className = "acc-body";

  // gif (bibliothèque publique importée en phase 2, ou gif ajouté à la main)
  const libEx = libExForName;
  const gifUrl = gifUrlOf(libEx);
  const gifRow = document.createElement("div");
  gifRow.className = "gif-row";
  if (gifUrl) {
    gifRow.innerHTML = `
      <div class="gif-thumb"><img src="${gifUrl}" alt="${escapeHtml(displayName)}" loading="lazy"></div>
      <div class="gif-meta"><span class="t">${escapeHtml(libEx.target || libEx.bodyPart || "")}</span></div>
    `;
  } else {
    gifRow.innerHTML = `
      <div class="gif-thumb"><svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor"><path d="M8 5v14l11-7z"/></svg></div>
      <div class="gif-meta"><span class="t">pas de démonstration pour cet exercice</span></div>
    `;
  }
  body.appendChild(gifRow);

  // Note personnelle sur l'exercice, modifiable depuis la séance ou la
  // bibliothèque (à la demande de Christine) - stockée sur l'exercice de
  // bibliothèque, donc partagée entre les deux vues.
  if (libExForName) {
    const noteWrap = document.createElement("div");
    noteWrap.className = "exo-note";
    noteWrap.innerHTML = `
      <span class="field-label">Note</span>
      <textarea class="exo-note-input" rows="2" placeholder="Une info à te rappeler...">${escapeHtml(libExForName.note || "")}</textarea>
    `;
    noteWrap.querySelector("textarea").addEventListener("click", (e) => e.stopPropagation());
    noteWrap.querySelector("textarea").addEventListener("change", async (e) => {
      libExForName.note = e.target.value;
      libExForName.updatedAt = Date.now();
      await Db.updateLibraryExercise(libExForName);
    });
    body.appendChild(noteWrap);
  }

  // historique + suggestion (section 6 de la spec : "noté trop léger → essaie
  // 2×15 aujourd'hui")
  if (last) {
    // Le tour le plus informatif de la dernière séance : le DERNIER tour où
    // un poids a été renseigné (même logique que Progrès - "le poids de la
    // dernière répète de chaque séance", demande de Christine du
    // 14/09/2026), et non plus systématiquement le 1er tour. Sans quoi le
    // ressenti affiché ici pouvait être vide alors qu'elle l'avait bien noté
    // sur un tour suivant (remonté le 18/09/2026 : "sur la dernière fois
    // rajoute mon ressenti").
    const lastRounds = last.rounds || [];
    let lastRecorded = null;
    for (const round of lastRounds) {
      // Voir le commentaire équivalent dans computeRecordWeightLabel : un
      // tour rempli hors ordre laisse des "trous" (undefined) dans le
      // tableau, qu'un for...of visite quand même.
      if (round && round.weight) lastRecorded = round;
    }
    if (!lastRecorded) lastRecorded = lastRounds[lastRounds.length - 1] || null;
    const lastRoundWeight = lastRecorded ? lastRecorded.weight : null;
    const lastRoundFeeling = lastRecorded ? lastRecorded.feeling : null;
    const lastWeightTxt = weightLabel(ex.type, lastRoundWeight);
    const lastFeeling = feelingLabel(lastRoundFeeling);
    const suggestion = suggestNextWeight(ex.type, lastRoundWeight, lastRoundFeeling);
    const histo = document.createElement("div");
    histo.className = "history-line";
    histo.innerHTML = `Dernière fois - <b>${lastWeightTxt}</b>${lastFeeling ? `, noté « ${lastFeeling} »` : ""}${suggestion ? ` → <b>${suggestion}</b>` : ""}.`;
    body.appendChild(histo);
  }

  // répétitions cible
  const repsStepper = document.createElement("div");
  repsStepper.className = "reps-stepper";
  repsStepper.innerHTML = `
    <span class="field-label">Répétitions par tour</span>
    <div class="stepper-ctrl">
      <button data-step="-1">–</button>
      <span class="num">${ex.targetReps}</span>
      <button data-step="1">+</button>
    </div>
  `;
  repsStepper.querySelectorAll("button").forEach((btn) => {
    btn.addEventListener("click", async () => {
      ex.targetReps = Math.max(1, ex.targetReps + parseInt(btn.dataset.step, 10));
      await Db.updateExerciseSession(ex);
      await renderExerciseList();
      reopenCard(ex.id);
    });
  });
  body.appendChild(repsStepper);

  // tours - chronologie verticale : seul le tour en cours (le premier non
  // validé, ou le dernier si tous le sont) s'ouvre en grand avec reps/poids
  // modifiables en tapant dessus ; les autres restent compacts avec une
  // pastille numérotée - UX reprise de la "vue focus" inspirée d'une app de
  // référence (demande de Christine du 16/12/2026), tout en gardant
  // l'accordéon par exercice (elle a explicitement demandé de NE PAS passer
  // au carrousel d'onglets de cette app de référence).
  const roundsWrap = document.createElement("div");
  roundsWrap.className = "rounds-timeline";
  roundsWrap.dataset.exerciseSessionId = ex.id;
  renderRoundsTimeline(roundsWrap, session, ex);
  body.appendChild(roundsWrap);

  // Changer d'exercice / supprimer cet exercice de la seance - a la demande
  // de Christine ("pouvoir supprimer ou modifier un exo mis dans une
  // seance"). "Modifier" = remplacer par un autre exercice de la
  // bibliotheque (le nombre de repetitions, lui, se change deja juste
  // au-dessus via le stepper "Repetitions par tour").
  const actionsRow = document.createElement("div");
  actionsRow.className = "exo-actions-row";
  actionsRow.innerHTML = `
    <button type="button" class="exo-action-btn" data-action="swap">changer d'exercice</button>
    <button type="button" class="exo-action-btn exo-action-danger" data-action="remove">supprimer</button>
  `;
  actionsRow.querySelector('[data-action="swap"]').addEventListener("click", (e) => {
    e.stopPropagation();
    openExerciseSwapModal(ex);
  });
  actionsRow.querySelector('[data-action="remove"]').addEventListener("click", async (e) => {
    e.stopPropagation();
    if (!confirm(`Supprimer « ${displayName} » de cette séance ? Cette action est définitive.`)) return;
    await Db.deleteExerciseSession(ex.id);
    // Sans ce recalcul, l'exercice resterait marqué "utilisé" dans la
    // bibliothèque alors qu'il vient d'être retiré de cette séance - même
    // bug que pour "changer d'exercice" (voir swapExerciseInSession).
    await recomputeLibraryUsageCount(ex.libraryExerciseId);
    await renderExerciseList();
  });
  body.appendChild(actionsRow);

  panel.appendChild(body);
  item.appendChild(head);
  item.appendChild(panel);
  return item;
}

function typeLabel(type) {
  return (MATERIAL_LABELS[type] || type || "").toLowerCase();
}
// Types sans charge chiffrée à saisir tour par tour (juste le ressenti) -
// l'élastique s'ajoute au poids du corps à la demande de Christine : la
// résistance d'une bande n'est pas un poids en kg qu'on peut suivre pareil.
// "Banc" rejoint ces deux-là à la demande de Christine du 16/09/2026 : "si
// j'utilise le matériel banc, pas besoin de mettre de poids".
function isWeightlessType(type) {
  return type === "poids_du_corps" || type === "elastique" || type === "banc";
}
function feelingLabel(f) {
  return { light: "trop léger", good: "bien", heavy: "trop lourd" }[f] || "";
}
// Suggestion simple (phase 6 du plan) : à partir du poids et du ressenti du
// dernier passage, propose une charge pour aujourd'hui. Ne se prononce pas
// si le dernier ressenti était "bien", ou si aucun poids n'a été noté.
// 0 permet de suggerer "la barre seule" (sans poids ajoute) quand on redescend
// depuis 2x5 - a la demande de Christine.
const WEIGHT_STEPS = [0, 5, 10, 15, 20];
function suggestNextWeight(type, weight, feeling) {
  if (!feeling || feeling === "good") return null;
  if (type === "barre") {
    if (!weight) return null;
    const idx = WEIGHT_STEPS.indexOf(weight.added);
    if (feeling === "light") {
      const next = idx >= 0 && idx < WEIGHT_STEPS.length - 1 ? WEIGHT_STEPS[idx + 1] : null;
      return next ? `essaie 2×${next} aujourd'hui` : `essaie une charge libre plus lourde aujourd'hui`;
    }
    // idx > 0 (et non "prev" tronque falsy) : 0 est une valeur valide, pas
    // une absence de valeur - un bug ici renverrait "allège encore" au lieu
    // de proposer "la barre seule" en repassant de 2x5 a 0.
    const prev = idx > 0 ? WEIGHT_STEPS[idx - 1] : null;
    if (prev === null) return "allège encore aujourd'hui";
    return prev === 0 ? "essaie la barre seule aujourd'hui" : `essaie 2×${prev} aujourd'hui`;
  }
  if (type === "halteres") {
    if (!weight) return null;
    const idx = WEIGHT_STEPS.indexOf(weight.perHand);
    if (feeling === "light") {
      const next = idx >= 0 && idx < WEIGHT_STEPS.length - 1 ? WEIGHT_STEPS[idx + 1] : null;
      return next ? `essaie ${next} kg par main aujourd'hui` : `essaie une charge libre plus lourde aujourd'hui`;
    }
    const prev = idx > 0 ? WEIGHT_STEPS[idx - 1] : null;
    return prev !== null ? `essaie ${prev} kg par main aujourd'hui` : `allège encore aujourd'hui`;
  }
  if (isWeightlessType(type)) {
    return feeling === "light" ? "essaie plus de répétitions aujourd'hui" : "réduis les répétitions si besoin aujourd'hui";
  }
  return null;
}

function roundWeight(ex, i) {
  return (ex.rounds && ex.rounds[i] && ex.rounds[i].weight) || null;
}
function roundFeeling(ex, i) {
  return (ex.rounds && ex.rounds[i] && ex.rounds[i].feeling) || null;
}
// Répétitions propres à CE tour (demande de Christine, maquette "vue focus"
// du 16/12/2026 : pouvoir éditer les reps tour par tour, pas seulement une
// cible unique pour tout l'exercice). Tant que le tour n'a pas sa propre
// valeur enregistrée, on affiche/édite la cible de l'exercice comme valeur
// de départ - champ additif, `ex.targetReps` continue d'exister et reste la
// valeur utilisée ailleurs (graphique de progrès, en-tête replié).
function roundReps(ex, i) {
  const r = ex.rounds && ex.rounds[i];
  return (r && typeof r.reps === "number") ? r.reps : ex.targetReps;
}
// Un tour "validé" (coché via le bouton check de la carte active - demande
// de Christine, maquette "vue focus" du 16/12/2026) fait avancer la
// chronologie au tour suivant. Distinct du simple fait d'avoir un poids
// enregistré : Christine peut vouloir ajuster un tour déjà rempli sans pour
// autant le "terminer".
function roundValidated(ex, i) {
  const r = ex.rounds && ex.rounds[i];
  return !!(r && r.validated);
}
// Le tour "actif" (carte ouverte en grand dans la chronologie) : le premier
// tour pas encore validé, ou le dernier tour si tous le sont déjà - même
// logique que la maquette (activeIndex = firstPending, ou le dernier tour
// si firstPending === -1).
function activeRoundIndex(ex, tours) {
  for (let i = 0; i < tours; i++) {
    if (!roundValidated(ex, i)) return i;
  }
  return tours - 1;
}
function buildRoundDot(index, state) {
  const dot = document.createElement("span");
  dot.className = "round-dot round-dot-" + state;
  dot.textContent = `${index + 1}`;
  dot.setAttribute("aria-label", `Tour ${index + 1}`);
  return dot;
}

// Si un tour n'a pas de poids saisi, on considère que c'est le même que le
// dernier tour renseigné avant lui (à la demande de Christine) - pas
// forcément le tour juste avant : remonte jusqu'au premier tour qui a un
// poids. Avant ce correctif, seuls le tour precedent et le tout premier
// tour etaient consultes, donc un 4e tour vide "sautait" le poids du 2e
// tour si le 3e etait lui aussi vide.
function lastKnownWeight(ex, beforeIndex) {
  for (let i = beforeIndex - 1; i >= 0; i--) {
    const w = roundWeight(ex, i);
    if (w) return w;
  }
  return null;
}

async function saveRound(ex, index, patch) {
  ex.rounds = ex.rounds || [];
  // Comble les tours sautés avec `null` plutôt que de laisser de vrais
  // "trous" (valeurs absentes, pas juste vides) dans le tableau : Christine
  // peut ouvrir n'importe quel tour dans l'accordéon, pas forcément dans
  // l'ordre, et `ex.rounds[index] = ...` sans avoir jamais touché les index
  // avant crée un trou à chacun d'eux. `null` est une valeur normale que le
  // reste du code (roundWeight/roundFeeling, et les gardes `if (!round)
  // continue` ajoutées en v54) traite déjà comme "tour pas encore rempli" -
  // un vrai trou, lui, fait planter Firestore à l'envoi vers le cloud
  // ("Unsupported field value: undefined", découvert le 21/09/2026) et
  // faisait planter certains calculs locaux avant la v54.
  for (let i = 0; i < index; i++) {
    if (ex.rounds[i] === undefined) ex.rounds[i] = null;
  }
  ex.rounds[index] = { ...(ex.rounds[index] || { round: index + 1 }), ...patch };
  await Db.updateExerciseSession(ex);
  // Minuteur de repos : démarre à chaque tour validé (poids ou ressenti),
  // voir plus haut - uniquement sur l'écran séance, qui est le seul endroit
  // d'où saveRound() est appelé.
  startRestTimer();
}

// Édition du poids total d'un tour via une saisie libre (utilisée par le
// gros chiffre tapable de la carte active ET par le chip du tour compact -
// mutualisé pour ne pas dupliquer la conversion barre/haltères). Retourne
// null si l'utilisateur annule ou saisit une valeur invalide.
// Enregistre une valeur de poids total saisie (en kg) pour ce tour, qu'elle
// vienne d'une saisie en place (gros chiffre, pas de popup - demande de
// Christine du 16/12/2026 : "il ne faut pas qu'une popup s'affiche mais
// changer direct") ou d'un prompt() (tours compacts, voir buildRoundCompact).
// Retourne null si la valeur saisie n'est pas un nombre.
async function commitRoundWeightValue(ex, index, rawVal) {
  // Même correction de virgule française que le champ "libre" du bloc poids.
  const val = parseFloat(String(rawVal).replace(",", "."));
  if (isNaN(val)) return null;
  const current = roundWeight(ex, index) || lastKnownWeight(ex, index);
  const bar = current ? current.bar : 15;
  const w2 = ex.type === "barre" ? { bar, added: Math.max(0, (val - bar) / 2) } : { perHand: val };
  const prevBest = await bestKnownWeightForLibraryExercise(ex.libraryExerciseId, ex.type, ex.id, index);
  await saveRound(ex, index, { weight: w2 });
  // `val` est le poids TOTAL pour la barre, mais PAR MAIN pour les haltères -
  // il faut le doubler pour comparer au record, qui est toujours une charge
  // totale (voir bestKnownWeightForLibraryExercise).
  const newTotal = ex.type === "barre" ? val : val * 2;
  return { w2, prevBest, newTotal };
}

async function promptEditRoundWeight(ex, index) {
  const current = roundWeight(ex, index) || lastKnownWeight(ex, index);
  const promptVal = prompt("Nouveau poids total (kg) pour ce tour :", current ? (ex.type === "barre" ? current.bar + current.added * 2 : current.perHand) : "");
  if (promptVal === null) return null;
  return commitRoundWeightValue(ex, index, promptVal);
}

// Édition "en place" d'un gros chiffre de la carte active (reps ou poids) :
// le bouton affichant la valeur se change en champ de saisie au clic, sans
// popup (demande de Christine du 16/12/2026). Validé par Entrée ou en
// cliquant ailleurs (blur) ; Échap annule. `commit(value)` doit enregistrer
// la saisie puis rafraîchir la chronologie lui-même (refreshRoundsTimelineFor) ;
// pour annuler on rafraîchit sans rien enregistrer, ce qui restaure
// l'affichage précédent.
function wireInlineNumberEdit(numBtn, ex, currentValueText, commit) {
  numBtn.addEventListener("click", () => {
    const input = document.createElement("input");
    input.type = "text";
    input.inputMode = "decimal";
    input.className = "round-block-num-input";
    input.value = currentValueText;
    numBtn.replaceWith(input);
    input.focus();
    input.select();
    let done = false;
    const finish = async (shouldCommit) => {
      if (done) return;
      done = true;
      if (shouldCommit) await commit(input.value);
      else await refreshRoundsTimelineFor(ex.id);
    };
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") { e.preventDefault(); input.blur(); }
      if (e.key === "Escape") { e.preventDefault(); finish(false); }
    });
    input.addEventListener("blur", () => finish(true));
  });
}

// Pas de la carte active (+/- sur le gros chiffre poids) : par incréments de
// 1 kg au total, quel que soit le type (barre ou haltères), à la demande de
// Christine du 16/12/2026 ("quand j'augmente les poids faut faire de 1 en
// 1") - avant, le pas suivait la granularité des boutons segmentés (10 kg
// barre / 5 kg haltères), jugée trop grossière pour ce stepper-ci.
async function stepRoundWeight(ex, index, deltaTotal) {
  const current = roundWeight(ex, index) || (ex.type === "barre" ? { bar: 15, added: 5 } : { perHand: 5 });
  const w2 = ex.type === "barre"
    ? { bar: current.bar, added: Math.max(0, current.added + deltaTotal / 2) }
    : { perHand: Math.max(0, current.perHand + deltaTotal) };
  const prevBest = await bestKnownWeightForLibraryExercise(ex.libraryExerciseId, ex.type, ex.id, index);
  await saveRound(ex, index, { weight: w2 });
  const newTotal = ex.type === "barre" ? w2.bar + w2.added * 2 : w2.perHand * 2;
  return { w2, prevBest, newTotal };
}

function buildFeelRow(ex, index, compact) {
  const row = document.createElement("div");
  row.className = "feel-row" + (compact ? " compact-feel" : "");
  const opts = [["light", "trop léger", compact ? "léger" : "trop léger"], ["good", "bien", "bien"], ["heavy", "trop lourd", compact ? "lourd" : "trop lourd"]];
  const current = roundFeeling(ex, index);
  for (const [value, , label] of opts) {
    const btn = document.createElement("button");
    btn.className = "feel-btn" + (current === value ? " sel-" + (value === "light" ? "light" : value === "good" ? "good" : "warn") : "");
    btn.textContent = label;
    btn.addEventListener("click", async () => {
      await saveRound(ex, index, { feeling: value });
      row.querySelectorAll(".feel-btn").forEach((b) => b.className = "feel-btn" + (compact ? " compact-feel" : ""));
      btn.classList.add("sel-" + (value === "light" ? "light" : value === "good" ? "good" : "warn"));
    });
    row.appendChild(btn);
  }
  return row;
}

// Carte du tour actif dans la chronologie (demande de Christine, maquette
// "vue focus" du 16/12/2026) : reps et poids affichés en gros chiffre,
// modifiables en tapant dessus ou via +/-, plus un bouton "valider" qui fait
// avancer la chronologie. Le détail barre/poids ajouté (nécessaire au
// calculateur de plaques) reste accessible via un petit panneau dépliable
// sous la ligne principale, pour ne pas perdre cette précision.
function buildRoundActive(session, ex, index) {
  const card = document.createElement("div");
  card.className = "round-row";

  const main = document.createElement("div");
  main.className = "round-row-main";

  const repsBlock = document.createElement("div");
  repsBlock.className = "round-block";
  repsBlock.innerHTML = `
    <div class="round-block-label">reps</div>
    <button type="button" class="round-block-num reps-num">${roundReps(ex, index)}</button>
    <div class="round-block-steppers">
      <button type="button" data-step="-1" aria-label="Moins une répétition">&minus;</button>
      <button type="button" data-step="1" aria-label="Plus une répétition">+</button>
    </div>
  `;
  wireInlineNumberEdit(repsBlock.querySelector(".reps-num"), ex, String(roundReps(ex, index)), async (rawVal) => {
    const n = parseInt(rawVal, 10);
    if (isNaN(n) || n < 1) { await refreshRoundsTimelineFor(ex.id); return; }
    await saveRound(ex, index, { reps: n });
    await refreshRoundsTimelineFor(ex.id);
  });
  repsBlock.querySelectorAll(".round-block-steppers button").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const next = Math.max(1, roundReps(ex, index) + parseInt(btn.dataset.step, 10));
      await saveRound(ex, index, { reps: next });
      await refreshRoundsTimelineFor(ex.id);
    });
  });
  main.appendChild(repsBlock);

  let wb = null;
  if (isWeightlessType(ex.type)) {
    const note = document.createElement("div");
    note.className = "round-block";
    note.innerHTML = `<div class="bodyweight-note">${ex.type === "elastique" ? "Élastique - pas de charge à saisir." : "Poids du corps - pas de charge à saisir."}</div>`;
    main.appendChild(note);
  } else {
    main.appendChild(Object.assign(document.createElement("div"), { className: "round-block-divider" }));

    const weightBlock = document.createElement("div");
    weightBlock.className = "round-block";
    const totalOf = (w) => (ex.type === "barre" ? w.bar + w.added * 2 : w.perHand);
    const w0 = roundWeight(ex, index) || (ex.type === "barre" ? { bar: 15, added: 5 } : { perHand: 5 });
    weightBlock.innerHTML = `
      <div class="round-block-label">kg</div>
      <button type="button" class="round-block-num weight-num">${totalOf(w0)}</button>
      <div class="round-block-steppers">
        <button type="button" data-delta="-1" aria-label="Moins de poids">&minus;</button>
        <button type="button" data-delta="1" aria-label="Plus de poids">+</button>
      </div>
    `;
    wireInlineNumberEdit(weightBlock.querySelector(".weight-num"), ex, String(totalOf(w0)), async (rawVal) => {
      const result = await commitRoundWeightValue(ex, index, rawVal);
      if (!result) { await refreshRoundsTimelineFor(ex.id); return; }
      await refreshRoundsTimelineFor(ex.id, { showRecordAtIndex: result.prevBest > 0 && result.newTotal > result.prevBest ? index : undefined });
    });
    weightBlock.querySelectorAll(".round-block-steppers button").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const result = await stepRoundWeight(ex, index, parseFloat(btn.dataset.delta));
        await refreshRoundsTimelineFor(ex.id, { showRecordAtIndex: result.prevBest > 0 && result.newTotal > result.prevBest ? index : undefined });
      });
    });
    main.appendChild(weightBlock);

    // Détail barre/poids ajouté (ou haltère) - repliable, pour garder la
    // précision nécessaire au calculateur de plaques sans encombrer la
    // ligne principale reps/poids/valider.
    wb = document.createElement("div");
    wb.className = "weight-block weight-block-detail";
    if (ex.type === "barre") {
      wb.innerHTML = `
        <div class="field-label">Barre utilisée</div>
        <div class="seg" data-role="bar">
          <button data-val="15" class="${w0.bar === 15 ? "sel" : ""}">15 kg</button>
          <button data-val="20" class="${w0.bar === 20 ? "sel" : ""}">20 kg</button>
        </div>
        <div class="field-label">Poids ajouté (par côté)</div>
        <div class="seg" data-role="added">
          <button data-val="0" class="${w0.added === 0 ? "sel" : ""}">0</button>
          <button data-val="5" class="${w0.added === 5 ? "sel" : ""}">2×5</button>
          <button data-val="10" class="${w0.added === 10 ? "sel" : ""}">2×10</button>
          <button data-val="15" class="${w0.added === 15 ? "sel" : ""}">2×15</button>
          <button data-val="20" class="${w0.added === 20 ? "sel" : ""}">2×20</button>
          <button data-val="libre" class="libre-btn">libre</button>
        </div>
        <div class="libre-row"><span>2 ×</span><input type="text" inputmode="decimal" placeholder="ex. 12,5"><span>kg</span></div>
        <div class="plate-line"></div>
      `;
    } else {
      wb.innerHTML = `
        <div class="field-label">Haltère (par main)</div>
        <div class="seg" data-role="perHand">
          <button data-val="5" class="${w0.perHand === 5 ? "sel" : ""}">5 kg</button>
          <button data-val="10" class="${w0.perHand === 10 ? "sel" : ""}">10 kg</button>
          <button data-val="15" class="${w0.perHand === 15 ? "sel" : ""}">15 kg</button>
          <button data-val="20" class="${w0.perHand === 20 ? "sel" : ""}">20 kg</button>
          <button data-val="libre" class="libre-btn">libre</button>
        </div>
        <div class="libre-row"><span>par main :</span><input type="text" inputmode="decimal" placeholder="ex. 17,5"><span>kg</span></div>
      `;
    }
    wireWeightBlock(wb, ex, index, w0);
  }

  // Normalement ce tour n'est pas encore validé (c'est pour ça qu'il est
  // actif) - sauf cas particulier où TOUS les tours sont déjà validés, le
  // dernier reste alors affiché en carte active (voir activeRoundIndex).
  // Dans ce cas précis on permet de revenir en arrière directement ici, pas
  // seulement depuis un tour compact (demande de Christine du 16/12/2026).
  const alreadyValidated = roundValidated(ex, index);
  const validateBtn = document.createElement("button");
  validateBtn.type = "button";
  validateBtn.className = "round-validate" + (alreadyValidated ? " round-validate-undo" : "");
  validateBtn.setAttribute("aria-label", alreadyValidated ? "Revenir en arrière sur ce tour" : "Valider ce tour");
  validateBtn.innerHTML = alreadyValidated
    ? `<svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4"><path d="M9 14l-5-5 5-5M4 9h10a6 6 0 010 12h-1"/></svg>`
    : `<svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6"><path d="M5 13l4 4L19 7"/></svg>`;
  validateBtn.addEventListener("click", async () => {
    await saveRound(ex, index, { validated: !alreadyValidated });
    await refreshRoundsTimelineFor(ex.id);
  });
  main.appendChild(validateBtn);

  card.appendChild(main);
  // Détail barre/poids ajouté replié par défaut (demande de Christine du
  // 16/12/2026 : "tu peux cacher barre utilisée / poids (déplier ?) car
  // c'est le poids total le plus important") - le gros chiffre KG reste la
  // valeur de référence, ce détail (utile au calculateur de plaques) ne
  // s'affiche qu'à la demande via le lien "déplier".
  if (wb) {
    const detailToggle = document.createElement("button");
    detailToggle.type = "button";
    detailToggle.className = "weight-detail-toggle";
    detailToggle.textContent = "déplier barre / poids ajouté ▾";
    detailToggle.addEventListener("click", () => {
      const open = wb.classList.toggle("open");
      detailToggle.textContent = open ? "replier barre / poids ajouté ▴" : "déplier barre / poids ajouté ▾";
    });
    card.appendChild(detailToggle);
    card.appendChild(wb);
  }
  const recordBanner = document.createElement("div");
  recordBanner.className = "record-banner";
  recordBanner.textContent = "🏆 Nouveau record personnel sur cet exercice !";
  card.appendChild(recordBanner);

  card.appendChild(buildFeelRow(ex, index, false));
  return card;
}

function wireWeightBlock(wb, ex, index, currentWeight) {
  const updateTotal = (w) => {
    // Calculateur de plaques (demande de Christine, benchmark concurrents du
    // 16/12/2026) - uniquement pour la barre, le poids ajouté PAR CÔTÉ. Le
    // gros chiffre total vit maintenant dans le bloc principal de la carte
    // active (round-block "kg"), ce panneau de détail ne garde que la
    // composition barre+ajouté nécessaire aux plaques.
    const plateEl = wb.querySelector(".plate-line");
    if (plateEl && ex.type === "barre") {
      const composition = `${w.bar} kg + 2×${w.added}`;
      plateEl.textContent = w.added > 0
        ? `${composition} · plaques par côté : ${plateBreakdown(w.added)}`
        : `${composition} · barre seule, pas de poids à ajouter`;
    }
  };
  updateTotal(currentWeight);

  const weightTotalOf = (w) => (ex.type === "barre" ? w.bar + w.added * 2 : w.perHand * 2);

  wb.querySelectorAll(".seg").forEach((seg) => {
    seg.querySelectorAll("button").forEach((btn) => {
      btn.addEventListener("click", async () => {
        seg.querySelectorAll("button").forEach((b) => b.classList.remove("sel"));
        const libreRow = seg.parentElement.querySelector(".libre-row");
        if (btn.dataset.val === "libre") {
          btn.classList.add("sel");
          if (libreRow) libreRow.classList.add("open");
          return;
        }
        if (libreRow) libreRow.classList.remove("open");
        btn.classList.add("sel");
        const role = seg.dataset.role;
        const w = { ...(roundWeight(ex, index) || (ex.type === "barre" ? { bar: 15, added: 5 } : { perHand: 5 })) };
        w[role] = parseFloat(btn.dataset.val);
        // Record personnel en direct (demande de Christine, benchmark
        // concurrents du 16/12/2026) - comparé AVANT d'enregistrer le
        // nouveau poids, sinon le record "précédent" serait déjà celui
        // qu'on vient de saisir. Ce tour (ex.id + index) est exclu de la
        // comparaison : sinon rajuster plusieurs fois le poids d'un même
        // tour se battrait contre sa propre valeur juste sauvegardée.
        const prevBest = await bestKnownWeightForLibraryExercise(ex.libraryExerciseId, ex.type, ex.id, index);
        await saveRound(ex, index, { weight: w });
        updateTotal(w);
        // Reconstruit toute la chronologie du tour (gros chiffre, tours
        // suivants qui héritent "comme avant", etc.) - voir
        // refreshRoundsTimelineFor ; referme ce panneau de détail, ce qui
        // est un compromis acceptable pour garder la logique simple.
        await refreshRoundsTimelineFor(ex.id, { showRecordAtIndex: prevBest > 0 && weightTotalOf(w) > prevBest ? index : undefined });
      });
    });
  });

  wb.querySelectorAll(".libre-row input").forEach((input) => {
    input.addEventListener("change", async () => {
      const seg = input.closest(".weight-block").querySelector(".seg[data-role='added'], .seg[data-role='perHand']");
      const role = seg.dataset.role;
      const w = { ...(roundWeight(ex, index) || (ex.type === "barre" ? { bar: 15, added: 5 } : { perHand: 5 })) };
      // Le champ est en texte libre (voir plus haut) plutôt qu'un <input
      // type="number"> - un clavier français tape "0,5" avec une virgule, que
      // parseFloat() ne reconnaît pas comme décimale (il l'aurait lu comme
      // juste "0"). À la demande de Christine du 18/09/2026 : elle ne
      // parvenait pas à saisir un demi-kilo en poids libre.
      w[role] = parseFloat(String(input.value).replace(",", ".")) || 0;
      const prevBest = await bestKnownWeightForLibraryExercise(ex.libraryExerciseId, ex.type, ex.id, index);
      await saveRound(ex, index, { weight: w });
      updateTotal(w);
      await refreshRoundsTimelineFor(ex.id, { showRecordAtIndex: prevBest > 0 && weightTotalOf(w) > prevBest ? index : undefined });
    });
  });
}

// Construit (ou reconstruit en place) toute la chronologie des tours d'un
// exercice : le premier tour pas encore validé (ou le dernier si tous le
// sont) s'affiche en carte active, les autres en lignes compactes - voir
// activeRoundIndex. Appelée au premier rendu de la carte ET après chaque
// changement (reps, poids, validation), pour que la position de la carte
// active se décale correctement dans la liste.
function renderRoundsTimeline(wrap, session, ex) {
  wrap.innerHTML = "";
  const activeIndex = activeRoundIndex(ex, session.tours);
  for (let r = 0; r < session.tours; r++) {
    const item = document.createElement("div");
    item.className = "round-item";
    item.dataset.roundIndex = r;
    item.appendChild(buildRoundDot(r, r === activeIndex ? "active" : roundValidated(ex, r) ? "done" : "pending"));
    item.appendChild(r === activeIndex ? buildRoundActive(session, ex, r) : buildRoundCompact(session, ex, r));
    wrap.appendChild(item);
  }
}

// Reconstruit la chronologie des tours d'un exercice donné après un
// changement (reps, poids, validation) - sans tout re-render/refermer la
// carte d'exercice comme le ferait renderExerciseList(). `showRecordAtIndex`
// affiche le bandeau "nouveau record" sur le tour concerné une fois la
// chronologie reconstruite (sa rangée DOM précédente a été remplacée).
async function refreshRoundsTimelineFor(exerciseSessionId, options) {
  const wrap = document.querySelector(`.rounds-timeline[data-exercise-session-id="${exerciseSessionId}"]`);
  if (!wrap) return;
  const session = await Db.getSession(currentSessionId);
  const all = await Db.getExerciseSessionsForSession(currentSessionId);
  const ex = all.find((e) => e.id === exerciseSessionId);
  if (!ex || !session) return;
  renderRoundsTimeline(wrap, session, ex);
  if (options && typeof options.showRecordAtIndex === "number") {
    const item = wrap.querySelector(`.round-item[data-round-index="${options.showRecordAtIndex}"]`);
    if (item) showRecordBanner(item);
  }
}

function buildRoundCompact(session, ex, index) {
  const row = document.createElement("div");
  row.className = "round-compact";
  const top = document.createElement("div");
  top.className = "rc-top";

  // Reps de ce tour, éditables en tapant dessus (même mécanique que le chip
  // poids juste en dessous) - demande de Christine du 16/12/2026.
  const repsChip = document.createElement("button");
  repsChip.className = "rc-reps";
  repsChip.textContent = `${roundReps(ex, index)} reps ✎`;
  repsChip.addEventListener("click", async () => {
    const promptVal = prompt("Nombre de répétitions pour ce tour :", String(roundReps(ex, index)));
    if (promptVal === null) return;
    const val = parseInt(promptVal, 10);
    if (isNaN(val) || val < 1) return;
    await saveRound(ex, index, { reps: val });
    await refreshRoundsTimelineFor(ex.id);
  });
  top.appendChild(repsChip);

  if (!isWeightlessType(ex.type)) {
    const chip = document.createElement("button");
    chip.className = "rc-weight";
    const explicitWeight = roundWeight(ex, index);
    const w = explicitWeight || lastKnownWeight(ex, index);
    chip.textContent = w
      ? weightLabel(ex.type, w) + (explicitWeight ? "" : " (comme avant)") + " ✎"
      : "définir le poids ✎";
    chip.addEventListener("click", async () => {
      const result = await promptEditRoundWeight(ex, index);
      if (!result) return;
      await refreshRoundsTimelineFor(ex.id, { showRecordAtIndex: result.prevBest > 0 && result.newTotal > result.prevBest ? index : undefined });
    });
    top.appendChild(chip);
  }
  if (roundValidated(ex, index)) {
    // Tour validé : permet de revenir en arrière (demande de Christine du
    // 16/12/2026 "quand je valide un tour, je veux pouvoir revenir en
    // arrière") - redevient le tour actif au clic.
    const undoBtn = document.createElement("button");
    undoBtn.type = "button";
    undoBtn.className = "rc-done";
    undoBtn.setAttribute("aria-label", "Revenir en arrière sur ce tour");
    undoBtn.innerHTML = `fait <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" aria-hidden="true"><path d="M9 14l-5-5 5-5M4 9h10a6 6 0 010 12h-1"/></svg>`;
    undoBtn.addEventListener("click", async () => {
      await saveRound(ex, index, { validated: false });
      await refreshRoundsTimelineFor(ex.id);
    });
    top.appendChild(undoBtn);
  }
  row.appendChild(top);
  const recordBanner = document.createElement("div");
  recordBanner.className = "record-banner";
  recordBanner.textContent = "🏆 Nouveau record personnel sur cet exercice !";
  row.appendChild(recordBanner);
  row.appendChild(buildFeelRow(ex, index, true));
  return row;
}

function reopenCard(exerciseSessionId) {
  const item = document.querySelector(`.acc-item[data-exercise-session-id="${exerciseSessionId}"]`);
  if (item) item.classList.add("open");
}

// ---------- Bibliothèque ----------

// Regroupement des muscles ciblés (champ "target" du jeu de données) en
// catégories simples pour le filtre de la bibliothèque, à la demande de
// Christine ("classer les gifs par catégorie : fesses, dos, bras...").
const TARGET_CATEGORIES = [
  { key: "fessiers", label: "Fessiers", targets: ["glutes"] },
  { key: "dos", label: "Dos", targets: ["upper back", "lats", "spine", "traps", "serratus anterior", "levator scapulae"] },
  { key: "bras", label: "Bras", targets: ["biceps", "triceps", "forearms"] },
  { key: "pectoraux", label: "Pectoraux", targets: ["pectorals"] },
  { key: "epaules", label: "Épaules", targets: ["delts"] },
  { key: "abdos", label: "Abdos", targets: ["abs"] },
  { key: "jambes", label: "Jambes", targets: ["quads", "hamstrings", "calves", "adductors", "abductors"] },
  { key: "cardio", label: "Cardio", targets: ["cardiovascular system"] },
];
const TARGET_TO_CATEGORY = {};
for (const cat of TARGET_CATEGORIES) {
  for (const t of cat.targets) TARGET_TO_CATEGORY[t] = cat.key;
}
function categoryOf(ex) {
  return TARGET_TO_CATEGORY[(ex.target || "").toLowerCase()] || "autres";
}

// Deuxième filtre, par matériel (à la demande de Christine, combinable avec
// le filtre par muscle et la recherche texte).
// "Élastique" est place juste apres "Barre" (avant Câble/Machine) pour rester
// visible sans avoir a faire defiler la rangee sur telephone - a la demande
// de Christine, qui ne le voyait pas alors qu'il existait deja plus loin
// dans la liste.
//
// Modèle "matériel" unifié (à la demande de Christine du 16/09/2026, suite à
// trois demandes liées : pouvoir changer le matériel d'un exercice depuis la
// bibliothèque et que ça change aussi les séances, un matériel "Banc" sans
// charge à saisir, et pouvoir classer un exercice sur plusieurs matériels).
// Choix validé par Christine (voir AskUserQuestion) : chaque exercice a UN
// matériel PRINCIPAL (ex.type - même champ qu'avant, qui pilotait déjà la
// forme de saisie du poids par tour) qui pilote seul la saisie de poids, et
// peut en plus avoir des matériels SECONDAIRES (ex.secondaryTypes, tableau)
// qui ne servent qu'à le retrouver dans plusieurs filtres sans toucher à la
// saisie de poids. "Banc" et "Poids du corps"/"Élastique" sont sans charge à
// saisir - voir isWeightlessType ci-dessous.
const MATERIAL_TYPES = [
  { key: "poids_du_corps", label: "Poids du corps" },
  { key: "halteres", label: "Haltères" },
  { key: "barre", label: "Barre" },
  { key: "banc", label: "Banc" },
  { key: "elastique", label: "Élastique" },
  { key: "cable", label: "Câble" },
  { key: "machine", label: "Machine" },
  { key: "kettlebell", label: "Kettlebell" },
  { key: "medecine_ball", label: "Médecine ball" },
  { key: "box", label: "Box" },
  { key: "inconnu", label: "Autre / à classer" },
];
const MATERIAL_LABELS = {};
for (const m of MATERIAL_TYPES) MATERIAL_LABELS[m.key] = m.label;

// Peuple un <select> avec la liste des matériels (une seule fois - voir
// dataset.built) - remplace trois listes d'options recopiées à la main dans
// index.html (nouvel exercice depuis une séance, nouvel exercice depuis la
// bibliothèque, fiche détail) qui se seraient désynchronisées à chaque ajout
// de matériel (ex. Box, Médecine ball).
function populateMaterialSelect(selectEl) {
  if (selectEl.dataset.built) return;
  selectEl.dataset.built = "1";
  for (const m of MATERIAL_TYPES) {
    const opt = document.createElement("option");
    opt.value = m.key;
    opt.textContent = m.label;
    selectEl.appendChild(opt);
  }
}

// Classification automatique initiale, à partir du champ matériel brut du
// jeu de données (et du nom anglais pour détecter un exercice fait sur banc,
// ex. "Dumbbell Bench Press" - absent du jeu de données comme valeur de
// matériel à part). Sert 1) au premier import de la bibliothèque publique et
// 2) à la migration ponctuelle des exercices déjà importés avant cette
// version (voir migrateLibraryMaterialTypes) - jamais appliquée à un exercice
// dont Christine a choisi le matériel à la main (ex.typeManuallySet).
const RAW_EQUIPMENT_TO_MATERIAL = {
  "body weight": "poids_du_corps",
  "assisted": "poids_du_corps",
  "dumbbell": "halteres",
  "barbell": "barre",
  "ez barbell": "barre",
  "olympic barbell": "barre",
  "trap bar": "barre",
  "band": "elastique",
  "resistance band": "elastique",
  "cable": "cable",
  "leverage machine": "machine",
  "smith machine": "machine",
  "sled machine": "machine",
  "stepmill machine": "machine",
  "elliptical machine": "machine",
  "upper body ergometer": "machine",
  "skierg machine": "machine",
  "stationary bike": "machine",
  "kettlebell": "kettlebell",
  "medicine ball": "medecine_ball",
};
// "Box" (ajouté à la demande de Christine du 16/09/2026) n'a pas de
// classification automatique : les seuls exercices du jeu de données dont le
// nom contient "box" sont surtout des faux positifs ("boxing", "stepbox") -
// contrairement à "banc" (voir plus haut), pas de règle fiable à détecter.
// Reste uniquement un choix manuel possible depuis la fiche bibliothèque.
function classifyMaterialFromEquipment(ex) {
  if ((ex.name || "").toLowerCase().includes("bench")) return "banc";
  return RAW_EQUIPMENT_TO_MATERIAL[(ex.equipment || "").toLowerCase()] || ex.type || "inconnu";
}

// Un exercice correspond à un chip matériel s'il a ce matériel en principal
// OU en secondaire (voir le commentaire sur MATERIAL_TYPES ci-dessus).
function exerciseHasMaterial(ex, key) {
  if (!key) return true;
  return ex.type === key || (ex.secondaryTypes || []).includes(key);
}

// Change le matériel principal d'un exercice de bibliothèque et répercute ce
// changement sur toutes les séances déjà enregistrées avec cet exercice - à
// la demande explicite de Christine ("qui changera dans les séances"). Ne
// touche jamais aux poids déjà saisis tour par tour : si l'ancien matériel
// attendait une autre forme de saisie (ex. barre -> haltères), les anciens
// poids peuvent ne plus s'afficher correctement pour ces séances passées -
// risque assumé par Christine (voir AskUserQuestion).
async function applyMaterialTypeChange(libEx, newType, opts = {}) {
  const manual = opts.manual !== false;
  libEx.type = newType;
  libEx.typeManuallySet = manual;
  libEx.updatedAt = Date.now();
  await Db.updateLibraryExercise(libEx);
  const sessions = await Db.getExerciseSessionsByLibraryId(libEx.id);
  for (const es of sessions) {
    es.type = newType;
    await Db.updateExerciseSession(es);
  }
}

// Migration ponctuelle (une seule fois par appareil) : reclassifie les
// exercices déjà importés avant l'ajout du modèle matériel unifié, avec la
// même logique que le nouvel import (voir classifyMaterialFromEquipment) -
// sans quoi "Câble"/"Machine"/"Kettlebell"/"Banc" resteraient vides pour tout
// ce qui a été importé avant cette version.
async function migrateLibraryMaterialTypes() {
  const FLAG = "carnetMuscuMaterialMigrationV1";
  if (localStorage.getItem(FLAG)) return;
  try {
    const all = await Db.getAllLibraryExercises();
    for (const ex of all) {
      if (ex.typeManuallySet) continue;
      const classified = classifyMaterialFromEquipment(ex);
      if (classified && classified !== ex.type) {
        // La migration reclasse d'après une règle automatique, pas un choix
        // de Christine - manual:false pour ne pas bloquer une reclassification
        // future si la règle automatique est encore améliorée.
        await applyMaterialTypeChange(ex, classified, { manual: false });
      }
    }
  } finally {
    localStorage.setItem(FLAG, "1");
  }
}

// Migration ponctuelle (une seule fois par appareil) : traduit "dumbbell"/
// "barbell" dans le nom des exercices déjà importés avant l'ajout de
// frenchizeEquipmentWords - sans quoi seuls les exercices importés APRÈS
// cette version afficheraient un nom en français.
async function migrateFrenchizeExerciseNames() {
  // V2 (16/09/2026) : Christine a demandé la traduction d'autres mots
  // (arm/leg/standing/bodyweight) après la V1 - un nouveau numéro de version
  // pour que ça se rejoue même sur un appareil où la V1 avait déjà tourné.
  const FLAG = "carnetMuscuFrenchNamesMigrationV2";
  if (localStorage.getItem(FLAG)) return;
  try {
    const all = await Db.getAllLibraryExercises();
    for (const ex of all) {
      const translated = frenchizeEquipmentWords(ex.name);
      if (translated !== ex.name) {
        ex.name = translated;
        ex.updatedAt = Date.now();
        await Db.updateLibraryExercise(ex);
      }
    }
  } finally {
    localStorage.setItem(FLAG, "1");
  }
}

let libraryCategory = null; // null = "Tout" (filtre par muscle)
let libraryEquipment = null; // null = "Tout" (filtre par matériel)
let libraryQuickFilter = null; // null = "Tout" | "favorites" | "used"

function renderLibraryCategoryChips() {
  buildChipRowCustom(
    "library-categories",
    [{ key: null, label: "Tout" }, ...TARGET_CATEGORIES, { key: "autres", label: "Autres" }],
    () => libraryCategory,
    (key) => { libraryCategory = key; renderLibrary(document.getElementById("library-search").value); }
  );
  buildChipRowCustom(
    "library-equipment",
    [{ key: null, label: "Tout matériel" }, ...MATERIAL_TYPES],
    () => libraryEquipment,
    (key) => { libraryEquipment = key; renderLibrary(document.getElementById("library-search").value); }
  );
  buildChipRowCustom(
    "library-quickfilter",
    [{ key: null, label: "Tout" }, { key: "favorites", label: "★ Favoris" }, { key: "used", label: "Les plus utilisés" }],
    () => libraryQuickFilter,
    (key) => { libraryQuickFilter = key; renderLibrary(document.getElementById("library-search").value); }
  );
}

async function renderLibrary(filterText) {
  renderLibraryCategoryChips();
  const gridEl = document.getElementById("library-grid");
  const statusEl = document.getElementById("lib-status");
  const count = await Db.countLibraryExercises();
  if (count === 0) {
    statusEl.textContent = "Import de la bibliothèque en cours (nécessite une connexion la première fois)…";
  }

  const q = (filterText || "").trim().toLowerCase();
  let results = (await Db.getAllLibraryExercises()).filter((ex) => matchesSearch(ex.name, q));
  if (libraryCategory) {
    results = results.filter((ex) => categoryOf(ex) === libraryCategory);
  }
  if (libraryEquipment) {
    results = results.filter((ex) => exerciseHasMaterial(ex, libraryEquipment));
  }
  // Ordre alphabétique par défaut quand on ne tape rien (à la demande de
  // Christine) ; trié par pertinence dès qu'une recherche est en cours (voir
  // sortByRelevance - demande du 13/09/2026, "fentes" faisait remonter des
  // exercices composés sans rapport avant les correspondances directes) -
  // sauf pour le filtre "les plus utilisés" qui garde son propre tri par
  // popularité.
  sortByRelevance(results, q);
  if (libraryQuickFilter === "favorites") {
    results = results.filter((ex) => ex.favorite);
  } else if (libraryQuickFilter === "used") {
    results = results.filter((ex) => (ex.usageCount || 0) > 0).sort((a, b) => (b.usageCount || 0) - (a.usageCount || 0));
  }
  gridEl.innerHTML = "";

  if (results.length === 0 && count > 0) {
    const empty = document.createElement("div");
    empty.className = "empty-state";
    empty.textContent = "Aucun exercice ne correspond à cette recherche.";
    gridEl.appendChild(empty);
    return;
  }

  // Pas de plafond artificiel ici : avec un plafond bas (120 avant), un
  // exercice renommé ou une catégorie un peu grande (fessiers = 144,
  // pectoraux = 158, abdos = 169...) disparaissait silencieusement de la
  // grille - bug constaté en testant. La recherche/les filtres suffisent à
  // réduire la liste ; le statut ci-dessous indique toujours combien
  // d'exercices correspondent.
  if (count > 0) {
    statusEl.textContent = `${results.length} exercice${results.length > 1 ? "s" : ""}`;
  }
  for (const ex of results) {
    const gifUrl = gifUrlOf(ex);
    const usage = ex.usageCount || 0;
    const item = document.createElement("div");
    item.className = "lib-item";
    item.innerHTML = `
      <button class="lib-fav-btn${ex.favorite ? " on" : ""}" title="Marquer comme favori" aria-label="Marquer comme favori">
        <svg width="20" height="20" viewBox="0 0 24 24" fill="${ex.favorite ? "currentColor" : "none"}" stroke="currentColor" stroke-width="1.8"><path d="M12 2l3.09 6.26L22 9.27l-5 4.87 1.18 6.88L12 17.77l-6.18 3.25L7 14.14 2 9.27l6.91-1.01L12 2z"/></svg>
      </button>
      <div class="lib-item-thumb">${gifUrl ? `<img src="${gifUrl}" alt="" loading="lazy">` : ""}</div>
      <div class="lib-item-name">${escapeHtml(ex.name)}</div>
      <div class="lib-item-sub">${escapeHtml(typeLabel(ex.type))}${usage > 0 ? `<div class="lib-item-usage">utilisé ${usage}×</div>` : ""}</div>
    `;
    item.addEventListener("click", () => openLibraryDetail(ex));
    item.querySelector(".lib-fav-btn").addEventListener("click", async (e) => {
      e.stopPropagation();
      ex.favorite = !ex.favorite;
      ex.updatedAt = Date.now();
      await Db.updateLibraryExercise(ex);
      renderLibrary(document.getElementById("library-search").value);
    });
    gridEl.appendChild(item);
  }
}

// Recalcule le "utilisé X×" d'un exercice de bibliothèque à partir des VRAIES
// séances qui l'utilisent encore (Db.getExerciseSessionsByLibraryId), plutôt
// que de maintenir un compteur qu'on incrémente à la main.
//
// Pourquoi : un compteur incrémenté au moment d'AJOUTER l'exercice à une
// séance (voir l'historique de bumpLibraryUsage) se déréglait dès qu'on
// changeait d'avis - "changer d'exercice" dans une séance (swapExerciseInSession)
// ou simplement le supprimer avant d'avoir fait un seul tour incrémentait
// quand même le compteur, qui ne redescendait jamais. Résultat pour Christine :
// des exercices marqués "utilisé X×" qu'elle n'avait en réalité jamais faits
// (ex. "Band bent-over hip extension", juste survolé en cherchant un autre
// exercice). En recalculant depuis les exerciseSessions à chaque fois qu'une
// séance change (ajout, remplacement, suppression - voir les appels de cette
// fonction et de recomputeLibraryUsageCount), le compteur reflète toujours
// exactement ce qui est réellement dans les séances, sans jamais dériver.
async function recomputeLibraryUsageCount(libraryExerciseId) {
  if (!libraryExerciseId) return;
  const libEx = await Db.getLibraryExercise(libraryExerciseId);
  if (!libEx) return;
  const uses = await Db.getExerciseSessionsByLibraryId(libraryExerciseId);
  libEx.usageCount = uses.length;
  await Db.updateLibraryExercise(libEx);
}

// Appelé quand un exercice est ajouté ou remplacé dans une séance (voir
// addExerciseToSession et swapExerciseInSession) : recalcule son compteur
// d'utilisation réel, et le marque favori automatiquement au passage - la
// modale d'ajout filtre par défaut sur les favoris (à la demande de
// Christine), donc un exercice utilisé mais jamais favorisé à la main (le
// cas de tous les exercices importés de la bibliothèque publique, comme
// "Hip Thrust") disparaissait de la liste dès la séance suivante.
async function bumpLibraryUsage(libraryExerciseId) {
  const libEx = await Db.getLibraryExercise(libraryExerciseId);
  if (!libEx) return;
  // Correctif du 13/09/2026 : ce favori automatique ne doit jouer qu'à la
  // TOUTE PREMIÈRE utilisation de l'exercice (usageCount encore à 0) - avant
  // ce correctif, il se redéclenchait à CHAQUE ajout/remplacement/duplication
  // de séance, et réécrasait donc systématiquement un favori que Christine
  // avait sciemment retiré entre-temps (exactement le bug "j'enlève un
  // favori, il revient" qu'elle a signalé - reproductible dès qu'elle
  // rajoutait ou dupliquait une séance avec cet exercice, sans lien avec la
  // synchro cloud). Sur les utilisations suivantes, on ne touche plus du
  // tout au favori : seul le compteur d'utilisation est mis à jour.
  if (!(libEx.usageCount > 0) && !libEx.favorite) {
    libEx.favorite = true;
    await Db.updateLibraryExercise(libEx);
  }
  await recomputeLibraryUsageCount(libraryExerciseId);
}

// Texte affiché sous le nom d'un exercice dans sa fiche détail - remplace
// l'ancien affichage du champ matériel brut du jeu de données (en anglais,
// peu lisible) par le matériel principal/secondaires choisis (voir
// MATERIAL_TYPES) maintenant que ce champ est modifiable par Christine.
function libDetailMetaText(ex) {
  const materialParts = [MATERIAL_LABELS[ex.type] || ex.type];
  if (ex.secondaryTypes && ex.secondaryTypes.length) {
    materialParts.push("aussi : " + ex.secondaryTypes.map((k) => MATERIAL_LABELS[k] || k).join(", "));
  }
  const usage = ex.usageCount || 0;
  return [materialParts.join(" - "), ex.target, ex.bodyPart, usage > 0 ? `utilisé ${usage}×` : null]
    .filter(Boolean)
    .join(" · ");
}

// Construit (une seule fois) les chips des matériels secondaires possibles
// pour la fiche détail d'un exercice - exclut le matériel choisi comme
// principal, qui ne peut pas être aussi secondaire.
function renderLibDetailSecondaryChips(primaryKey, selectedKeys) {
  const row = document.getElementById("lib-detail-material-secondary");
  row.innerHTML = "";
  for (const m of MATERIAL_TYPES) {
    if (m.key === primaryKey) continue;
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "lib-cat-chip" + (selectedKeys.includes(m.key) ? " sel" : "");
    btn.textContent = m.label;
    btn.dataset.key = m.key;
    // Le clic (bascule + enregistrement) est géré par délégation sur la
    // rangée elle-même dans openLibraryDetail - pas ici, pour ne pas basculer
    // deux fois la classe "sel" à chaque clic.
    row.appendChild(btn);
  }
}

function openLibraryDetail(ex) {
  const gifUrl = gifUrlOf(ex);
  document.getElementById("lib-detail-gif").innerHTML = gifUrl
    ? `<img src="${gifUrl}" alt="${escapeHtml(ex.name)}">`
    : `<div class="lib-detail-noGif">pas de démonstration pour cet exercice</div>`;
  document.getElementById("lib-detail-name").textContent = ex.name;
  document.getElementById("lib-detail-meta").textContent = libDetailMetaText(ex);
  document.getElementById("lib-detail-instr").textContent = ex.instructionsFr || "";
  // Note personnelle (à la demande de Christine) : modifiable ici comme
  // depuis une séance, mais elle ne sert vraiment que pendant les séances -
  // pas affichée dans la grille de la bibliothèque.
  const noteInput = document.getElementById("lib-detail-note-input");
  noteInput.value = ex.note || "";
  noteInput.onchange = async () => {
    ex.note = noteInput.value;
    ex.updatedAt = Date.now();
    await Db.updateLibraryExercise(ex);
  };
  document.getElementById("lib-detail-rename-field").hidden = true;
  // Modifier le matériel principal/secondaires (à la demande de Christine du
  // 16/09/2026). Le select est peuplé une seule fois (voir dataset.built) -
  // seule sa valeur et les chips secondaires changent à chaque ouverture.
  const materialSelect = document.getElementById("lib-detail-material-primary");
  populateMaterialSelect(materialSelect);
  const materialField = document.getElementById("lib-detail-material-field");
  const materialWarning = document.getElementById("lib-detail-material-warning");
  materialField.hidden = true;
  document.getElementById("lib-detail-material-btn").onclick = () => {
    materialSelect.value = ex.type || "inconnu";
    renderLibDetailSecondaryChips(ex.type, ex.secondaryTypes || []);
    materialWarning.hidden = true;
    materialField.hidden = false;
  };
  // Enregistre directement à chaque choix (matériel principal ou secondaire)
  // - à la demande de Christine du 16/09/2026 : avoir en plus un bouton
  // "Enregistrer" séparé après avoir déjà choisi le matériel faisait
  // "enregistrer deux fois". "Terminé" ne fait plus que refermer le panneau,
  // tout est déjà enregistré au moment où on le touche.
  const secondaryRow = document.getElementById("lib-detail-material-secondary");
  materialSelect.onchange = async () => {
    const currentSecondary = [...secondaryRow.querySelectorAll(".lib-cat-chip.sel")].map((b) => b.dataset.key);
    renderLibDetailSecondaryChips(materialSelect.value, currentSecondary);
    const changed = materialSelect.value !== ex.type;
    materialWarning.hidden = !changed;
    if (changed) await applyMaterialTypeChange(ex, materialSelect.value);
    document.getElementById("lib-detail-meta").textContent = libDetailMetaText(ex);
    await renderLibrary(document.getElementById("library-search").value);
  };
  secondaryRow.addEventListener("click", async (e) => {
    const btn = e.target.closest(".lib-cat-chip");
    if (!btn || !secondaryRow.contains(btn)) return;
    btn.classList.toggle("sel");
    ex.secondaryTypes = [...secondaryRow.querySelectorAll(".lib-cat-chip.sel")].map((b) => b.dataset.key);
    ex.updatedAt = Date.now();
    await Db.updateLibraryExercise(ex);
    document.getElementById("lib-detail-meta").textContent = libDetailMetaText(ex);
    await renderLibrary(document.getElementById("library-search").value);
  });
  document.getElementById("lib-detail-material-save").onclick = () => {
    materialField.hidden = true;
  };
  // Remplacer le gif par un lien (à la demande de Christine, après qu'une
  // photo ajoutée depuis son téléphone ait rendu une sauvegarde trop
  // volumineuse pour la synchronisation cloud - voir js/sync.js). Ne propose
  // volontairement que "lien", jamais "photo", pour ne pas recréer le
  // problème qu'on est en train de corriger.
  const gifField = document.getElementById("lib-detail-gif-field");
  const gifInput = document.getElementById("lib-detail-gif-input");
  gifField.hidden = true;
  document.getElementById("lib-detail-gif-btn").onclick = () => {
    gifInput.value = ex.gif && ex.gif.kind === "link" ? ex.gif.value : "";
    gifField.hidden = false;
    gifInput.focus();
  };
  document.getElementById("lib-detail-gif-cancel").onclick = () => {
    gifField.hidden = true;
  };
  document.getElementById("lib-detail-gif-save").onclick = async () => {
    const url = gifInput.value.trim();
    ex.gif = url ? { kind: "link", value: url } : null;
    ex.updatedAt = Date.now();
    await Db.updateLibraryExercise(ex);
    const gifUrl2 = gifUrlOf(ex);
    document.getElementById("lib-detail-gif").innerHTML = gifUrl2
      ? `<img src="${gifUrl2}" alt="${escapeHtml(ex.name)}">`
      : `<div class="lib-detail-noGif">pas de démonstration pour cet exercice</div>`;
    gifField.hidden = true;
  };
  document.getElementById("lib-detail-rename-btn").onclick = () => {
    document.getElementById("lib-detail-rename-input").value = ex.name;
    document.getElementById("lib-detail-rename-field").hidden = false;
    document.getElementById("lib-detail-rename-input").focus();
  };
  document.getElementById("lib-detail-rename-cancel").onclick = () => {
    document.getElementById("lib-detail-rename-field").hidden = true;
  };
  document.getElementById("lib-detail-rename-save").onclick = async () => {
    const newName = document.getElementById("lib-detail-rename-input").value.trim();
    if (!newName) return;
    ex.name = newName;
    ex.updatedAt = Date.now();
    await Db.updateLibraryExercise(ex);
    document.getElementById("lib-detail-name").textContent = ex.name;
    document.getElementById("lib-detail-rename-field").hidden = true;
    renderLibrary(document.getElementById("library-search").value);
  };
  const favBtn = document.getElementById("lib-detail-fav-btn");
  favBtn.textContent = ex.favorite ? "★ Dans les favoris" : "★ Ajouter aux favoris";
  favBtn.classList.toggle("on", !!ex.favorite);
  favBtn.onclick = async () => {
    ex.favorite = !ex.favorite;
    ex.updatedAt = Date.now();
    await Db.updateLibraryExercise(ex);
    favBtn.textContent = ex.favorite ? "★ Dans les favoris" : "★ Ajouter aux favoris";
    favBtn.classList.toggle("on", !!ex.favorite);
    renderLibrary(document.getElementById("library-search").value);
  };
  // Suppression de la bibliothèque (à la demande de Christine, pour nettoyer
  // les exercices créés en double ou par erreur). L'historique des séances
  // déjà faites avec cet exercice n'est pas touché - voir Db.deleteLibraryExercise.
  document.getElementById("lib-detail-delete-btn").onclick = async () => {
    if (!confirm(`Supprimer « ${ex.name} » de la bibliothèque ? Les séances passées qui l'utilisent ne seront pas modifiées, mais tu ne pourras plus le retrouver ni le réutiliser tel quel.`)) return;
    await Db.deleteLibraryExercise(ex.id);
    closeLibraryDetail();
    await renderLibrary(document.getElementById("library-search").value);
  };
  document.getElementById("library-detail-modal").classList.add("open");
}
function closeLibraryDetail() {
  document.getElementById("library-detail-modal").classList.remove("open");
}

// ---------- Ajouter un exercice à la bibliothèque (hors séance) ----------

let libNewGifKind = "link";
let libNewGifFileDataUrl = null;

function openLibraryAddModal() {
  document.getElementById("lib-new-name").value = "";
  populateMaterialSelect(document.getElementById("lib-new-type"));
  document.getElementById("lib-new-type").value = "barre";
  document.getElementById("lib-new-gif-link").value = "";
  document.getElementById("lib-new-gif-file").value = "";
  libNewGifKind = "link";
  libNewGifFileDataUrl = null;
  document.querySelectorAll("#lib-new-gif-kind button").forEach((b) => b.classList.toggle("sel", b.dataset.val === "link"));
  document.getElementById("lib-new-gif-link-field").hidden = false;
  document.getElementById("lib-new-gif-file-field").hidden = true;
  document.getElementById("library-add-modal").classList.add("open");
}
function closeLibraryAddModal() {
  document.getElementById("library-add-modal").classList.remove("open");
}

async function confirmAddLibraryExercise() {
  const name = document.getElementById("lib-new-name").value.trim();
  if (!name) {
    alert("Donne un nom à l'exercice.");
    return;
  }
  const type = document.getElementById("lib-new-type").value;
  let gif = null;
  if (libNewGifKind === "link") {
    const url = document.getElementById("lib-new-gif-link").value.trim();
    if (url) gif = { kind: "link", value: url };
  } else if (libNewGifKind === "file" && libNewGifFileDataUrl) {
    gif = { kind: "file", value: libNewGifFileDataUrl };
  }
  try {
    // Favori par défaut ici aussi, pour la même raison que côté séance : sinon
    // l'exercice n'apparaît plus dans la modale d'ajout (filtrée sur les
    // favoris par défaut) tant qu'on ne l'a pas favorisé à la main.
    await Db.addLibraryExercise({ name, type, gif, bodyPart: "", equipment: "", target: "", instructionsFr: "", favorite: true });
    closeLibraryAddModal();
    await renderLibrary(document.getElementById("library-search").value);
  } catch (err) {
    console.error("[carnet-muscu] échec de l'ajout à la bibliothèque :", err);
    alert("Impossible d'enregistrer cet exercice (" + (err && err.message ? err.message : "erreur inconnue") + "). Si tu avais choisi une photo/gif volumineux, réessaie avec un lien ou sans gif.");
  }
}

// ---------- Ajouter un exercice à une séance ----------

let newExerciseReps = 10;
let newExerciseName = "";
let modalCategory = null;
let modalEquipment = null;
let modalFavoritesOnly = false;
// Gif choisi lors de la création d'un tout nouvel exercice depuis une séance
// (à la demande de Christine, comme pour l'ajout depuis la bibliothèque).
let newExerciseGifKind = "link";
let newExerciseGifFileDataUrl = null;
// Exercice de bibliothèque déjà existant en cours de sélection (on passe par
// l'étape "répétitions" avant de l'ajouter, comme pour un exercice tout
// neuf) - null quand on crée un exercice qui n'existe pas encore.
let pendingExistingLibEx = null;
// Id de l'exerciseSession a REMPLACER (mode "changer d'exercice" ouvert
// depuis une carte de la séance) - null quand la modale sert a ajouter un
// nouvel exercice à la séance (comportement normal).
let swapTargetExerciseSessionId = null;
// Index de la ligne du brouillon d'import IA en cours de rattachement à un
// exercice (mode "choisir dans la bibliothèque" ouvert depuis une ligne du
// brouillon, voir renderAiImportReview) - null le reste du temps. On réutilise
// cette même modale de recherche (gifs + filtres) plutôt que le menu déroulant
// à choix limité, à la demande de Christine du 13/09/2026.
let aiImportPickRowIndex = null;

function buildModalChips() {
  buildChipRowCustom(
    "modal-quickfilter",
    [{ key: false, label: "Tout" }, { key: true, label: "★ Favoris" }],
    () => modalFavoritesOnly,
    (key) => { modalFavoritesOnly = key; searchExercisesInModal(document.getElementById("exercise-search-input").value); }
  );
  buildChipRowCustom(
    "modal-categories",
    [{ key: null, label: "Tout" }, ...TARGET_CATEGORIES, { key: "autres", label: "Autres" }],
    () => modalCategory,
    (key) => { modalCategory = key; searchExercisesInModal(document.getElementById("exercise-search-input").value); }
  );
  buildChipRowCustom(
    "modal-equipment",
    [{ key: null, label: "Tout matériel" }, ...MATERIAL_TYPES],
    () => modalEquipment,
    (key) => { modalEquipment = key; searchExercisesInModal(document.getElementById("exercise-search-input").value); }
  );
}

// Comme buildChipRow, mais l'action de sélection ne relance pas renderLibrary
// (utilisée à la fois par la bibliothèque et par la modale d'ajout).
// Les boutons ne sont créés qu'une fois (voir row.dataset.built), mais le
// surlignage "sel" est resynchronisé sur getSelected() à CHAQUE appel, pas
// seulement à la construction - avant ce correctif, rouvrir la modale (dont
// les chips ne sont construits qu'une fois) ne mettait jamais à jour le chip
// sélectionné tout seul : openExerciseModal() devait le refaire à la main en
// comparant le libellé affiché à des chaînes en dur ("★ Favoris", "Tout"...),
// fragile si un libellé venait à changer.
function buildChipRowCustom(rowId, chips, getSelected, onSelect) {
  const row = document.getElementById(rowId);
  if (!row.dataset.built) {
    row.dataset.built = "1";
    for (const c of chips) {
      const btn = document.createElement("button");
      btn.className = "lib-cat-chip";
      btn.textContent = c.label;
      btn.dataset.chipKey = JSON.stringify(c.key);
      btn.addEventListener("click", () => {
        onSelect(c.key);
        row.querySelectorAll(".lib-cat-chip").forEach((b) => b.classList.remove("sel"));
        btn.classList.add("sel");
      });
      row.appendChild(btn);
    }
  }
  const selectedKey = JSON.stringify(getSelected());
  row.querySelectorAll(".lib-cat-chip").forEach((b) => b.classList.toggle("sel", b.dataset.chipKey === selectedKey));
}

function openExerciseModal() {
  document.getElementById("exercise-search-input").value = "";
  document.getElementById("new-exercise-form").hidden = true;
  newExerciseReps = 10;
  newExerciseName = "";
  pendingExistingLibEx = null;
  swapTargetExerciseSessionId = null;
  aiImportPickRowIndex = null;
  document.getElementById("exercise-modal-title").textContent = "Ajouter un exercice";
  document.getElementById("confirm-add-exercise-verb").textContent = "Ajouter";
  modalCategory = null;
  modalEquipment = null;
  // Par défaut, on filtre sur les favoris à l'ouverture (à la demande de
  // Christine) - on ajoute un exercice depuis une séance le plus souvent
  // parmi les exos qu'on fait déjà régulièrement.
  modalFavoritesOnly = true;
  buildModalChips();
  document.getElementById("modal-quickfilter-group").hidden = false;
  document.getElementById("modal-categories-group").hidden = false;
  document.getElementById("modal-equipment-group").hidden = false;
  document.getElementById("new-exercise-reps-value").textContent = "10";
  document.getElementById("exercise-modal").classList.add("open");
  // Pas de focus auto sur le champ : sur téléphone ça ouvre le clavier tout
  // de suite et écrase les filtres/résultats avant même d'avoir tapé quoi
  // que ce soit. On laisse Christine ouvrir le clavier elle-même en touchant
  // le champ quand elle veut chercher par texte.
  searchExercisesInModal("");
}
function closeExerciseModal() {
  document.getElementById("exercise-modal").classList.remove("open");
  swapTargetExerciseSessionId = null;
  aiImportPickRowIndex = null;
}

// Ouvre la meme modale de recherche/creation d'exercice, mais en mode
// "remplacement" : au lieu d'ajouter un nouvel exercice a la seance, on met
// a jour l'exercice existant (ex.libraryExerciseId/name/type) - les tours
// deja saisis sont remis a zero puisqu'ils concernaient un autre exercice.
function openExerciseSwapModal(ex) {
  openExerciseModal();
  swapTargetExerciseSessionId = ex.id;
  document.getElementById("exercise-modal-title").textContent = "Changer d'exercice";
}

// Ouvre la même modale de recherche (gifs + filtres) pour rattacher une
// ligne du brouillon d'import IA à un exercice de la bibliothèque - demande
// de Christine du 13/09/2026 : le menu déroulant à 5 suggestions ne
// permettait pas de voir les gifs ni de filtrer par catégorie/matériel.
function openAiImportExercisePicker(rowIndex) {
  openExerciseModal();
  aiImportPickRowIndex = rowIndex;
  document.getElementById("exercise-modal-title").textContent = "Choisir un exercice";
  document.getElementById("confirm-add-exercise-verb").textContent = "Choisir";
}

// Rattache l'exercice choisi (existant ou tout juste créé) à la ligne du
// brouillon d'import IA en cours, puis referme la modale et rafraîchit
// l'aperçu (gif + menu déroulant de cette ligne).
function selectAiImportRowExercise(libEx) {
  if (aiImportPickRowIndex === null) return;
  const row = aiImportDraft.rows[aiImportPickRowIndex];
  if (!row.candidates.some((c) => c.id === libEx.id)) {
    row.candidates = [libEx, ...row.candidates];
  }
  row.selectedId = libEx.id;
  aiImportPickRowIndex = null;
  closeExerciseModal();
  renderAiImportReview();
}

async function searchExercisesInModal(query) {
  const rawQuery = query.trim();
  const q = rawQuery.toLowerCase();
  document.getElementById("new-exercise-form").hidden = true;
  pendingExistingLibEx = null;
  let results = (await Db.getAllLibraryExercises()).filter((ex) => matchesSearch(ex.name, q));
  if (modalCategory) results = results.filter((ex) => categoryOf(ex) === modalCategory);
  if (modalEquipment) results = results.filter((ex) => exerciseHasMaterial(ex, modalEquipment));
  if (modalFavoritesOnly) results = results.filter((ex) => ex.favorite);
  // Ordre alphabétique par défaut quand on ne tape rien, trié par pertinence
  // dès qu'une recherche est en cours - comme dans la bibliothèque (voir
  // sortByRelevance).
  sortByRelevance(results, rawQuery);
  // Pendant la saisie, on cache les rangées de filtres pour laisser toute la
  // place aux résultats - sur téléphone le clavier prend déjà la moitié de
  // l'écran, inutile de rogner encore plus l'espace visible.
  const hideFilters = rawQuery.length > 0;
  document.getElementById("modal-quickfilter-group").hidden = hideFilters;
  document.getElementById("modal-categories-group").hidden = hideFilters;
  document.getElementById("modal-equipment-group").hidden = hideFilters;
  const resultsEl = document.getElementById("exercise-search-results");
  resultsEl.innerHTML = "";

  // Le nombre de résultats affichés était limité à 8 dans tous les cas, ce
  // qui masquait silencieusement des favoris quand Christine en a plus que
  // ça (remonté le 13/09/2026 : "il manque des favoris"). On ne garde ce
  // plafond bas que pour le vrai cas "tout le catalogue, sans aucun filtre
  // ni recherche" (1300+ exercices, mauvais pour les perfs sur téléphone) -
  // dès qu'un filtre (favoris, catégorie, matériel) ou une recherche texte
  // réduit la liste, on affiche tout ce qui correspond.
  const noFilterAndNoQuery = !rawQuery && !modalFavoritesOnly && !modalCategory && !modalEquipment;
  const displayLimit = noFilterAndNoQuery ? 8 : results.length;

  for (const r of results.slice(0, displayLimit)) {
    const gifUrl = gifUrlOf(r);
    const div = document.createElement("div");
    div.className = "result-item result-item-withgif";
    div.innerHTML = `${gifUrl ? `<img src="${gifUrl}" alt="" loading="lazy">` : ""}<span>${escapeHtml(r.name)} (${typeLabel(r.type)})</span>`;
    // En mode "choisir pour l'import IA", un clic rattache directement -
    // pas besoin de repasser par l'étape "répétitions" (déjà réglable sur
    // la ligne elle-même).
    div.addEventListener("click", () => (aiImportPickRowIndex !== null ? selectAiImportRowExercise(r) : openReprsStepForExisting(r)));
    resultsEl.appendChild(div);
  }

  const exactMatch = results.some((r) => r.name.toLowerCase() === q);
  if (rawQuery && !exactMatch) {
    const addNew = document.createElement("div");
    addNew.className = "result-item result-item-new";
    addNew.textContent = `+ ajouter « ${rawQuery} » comme nouvel exercice`;
    addNew.addEventListener("click", () => openNewExerciseForm(rawQuery));
    resultsEl.appendChild(addNew);
  }
}

function openNewExerciseForm(name) {
  pendingExistingLibEx = null;
  newExerciseName = name;
  newExerciseReps = 10;
  document.getElementById("new-exercise-name-display").textContent = name;
  document.getElementById("confirm-add-exercise-verb").textContent = aiImportPickRowIndex !== null ? "Choisir" : swapTargetExerciseSessionId ? "Remplacer par" : "Ajouter";
  document.getElementById("new-exercise-reps-value").textContent = "10";
  document.getElementById("new-exercise-type-field").hidden = false;
  const newExerciseTypeSelect = document.getElementById("new-exercise-type");
  populateMaterialSelect(newExerciseTypeSelect);
  // "Barre" par défaut (comme avant, quand c'était la première option codée
  // en dur) - le select n'a plus d'ordre figé dans le HTML depuis qu'il est
  // peuplé depuis MATERIAL_TYPES, qui commence par "Poids du corps".
  newExerciseTypeSelect.value = "barre";
  // Remise à zéro du choix de gif à chaque nouvel exercice créé depuis la séance.
  newExerciseGifKind = "link";
  newExerciseGifFileDataUrl = null;
  document.getElementById("new-exercise-gif-link").value = "";
  document.getElementById("new-exercise-gif-file").value = "";
  document.querySelectorAll("#new-exercise-gif-kind button").forEach((b) => b.classList.toggle("sel", b.dataset.val === "link"));
  document.getElementById("new-exercise-gif-link-field").hidden = false;
  document.getElementById("new-exercise-gif-file-field").hidden = true;
  document.getElementById("new-exercise-gif-kind-field").hidden = false;
  document.getElementById("new-exercise-form").hidden = false;
}

// Un exercice de la bibliothèque existe déjà (trouvé par la recherche) : on
// demande juste le nombre de répétitions avant de l'ajouter à la séance,
// sans redemander son type (déjà connu).
function openReprsStepForExisting(libEx) {
  pendingExistingLibEx = libEx;
  newExerciseName = libEx.name;
  newExerciseReps = 10;
  document.getElementById("new-exercise-name-display").textContent = libEx.name;
  document.getElementById("confirm-add-exercise-verb").textContent = aiImportPickRowIndex !== null ? "Choisir" : swapTargetExerciseSessionId ? "Remplacer par" : "Ajouter";
  document.getElementById("new-exercise-reps-value").textContent = "10";
  document.getElementById("new-exercise-type-field").hidden = true;
  document.getElementById("new-exercise-gif-kind-field").hidden = true;
  document.getElementById("new-exercise-gif-link-field").hidden = true;
  document.getElementById("new-exercise-gif-file-field").hidden = true;
  document.getElementById("new-exercise-form").hidden = false;
}

async function addExerciseToSession(libraryExercise, targetReps) {
  const session = await Db.getSession(currentSessionId);
  const existing = await Db.getExerciseSessionsForSession(currentSessionId);
  await Db.addExerciseSession({
    sessionId: currentSessionId,
    libraryExerciseId: libraryExercise.id,
    name: libraryExercise.name,
    type: libraryExercise.type,
    targetReps: targetReps || 10,
    order: existing.length,
    rounds: [],
  });
  await bumpLibraryUsage(libraryExercise.id);
  closeExerciseModal();
  await renderExerciseList();
}

// Remplace un exercice deja present dans la seance par un autre (sans
// changer sa position) - les tours deja saisis sont remis a zero, car un
// poids/ressenti note pour un exercice n'a pas de sens pour un autre.
async function swapExerciseInSession(exerciseSessionId, libraryExercise, targetReps) {
  const all = await Db.getExerciseSessionsForSession(currentSessionId);
  const ex = all.find((e) => e.id === exerciseSessionId);
  if (!ex) return;
  const previousLibraryExerciseId = ex.libraryExerciseId; // voir recompute ci-dessous
  ex.libraryExerciseId = libraryExercise.id;
  ex.name = libraryExercise.name;
  ex.type = libraryExercise.type;
  ex.targetReps = targetReps || ex.targetReps;
  ex.rounds = [];
  await Db.updateExerciseSession(ex);
  await bumpLibraryUsage(libraryExercise.id);
  // L'exercice qu'on vient de remplacer n'est plus dans aucune séance sous
  // cet id (voir recomputeLibraryUsageCount) : sans ce recalcul, il resterait
  // marqué "utilisé" alors qu'on ne l'a fait que le temps de changer d'avis.
  if (previousLibraryExerciseId && previousLibraryExerciseId !== libraryExercise.id) {
    await recomputeLibraryUsageCount(previousLibraryExerciseId);
  }
  closeExerciseModal();
  await renderExerciseList();
  reopenCard(ex.id); // garde la carte ouverte sur le nouvel exercice
}

async function confirmAddExerciseFromModal() {
  // Avant, une erreur ici (ex. un gif photo trop volumineux pour être
  // enregistré) échouait en silence : le bouton ne faisait plus rien et
  // Christine avait l'impression que « l'ajout d'un nouvel exercice ne
  // marche pas », sans aucun message. On attrape maintenant l'erreur pour
  // au moins la prévenir au lieu de rester bloquée sans explication.
  try {
    if (pendingExistingLibEx) {
      if (aiImportPickRowIndex !== null) {
        selectAiImportRowExercise(pendingExistingLibEx);
        return;
      }
      if (swapTargetExerciseSessionId) {
        await swapExerciseInSession(swapTargetExerciseSessionId, pendingExistingLibEx, newExerciseReps);
        return;
      }
      await addExerciseToSession(pendingExistingLibEx, newExerciseReps);
      return;
    }
    if (!newExerciseName) return;
    const type = document.getElementById("new-exercise-type").value;
    let gif = null;
    if (newExerciseGifKind === "link") {
      const url = document.getElementById("new-exercise-gif-link").value.trim();
      if (url) gif = { kind: "link", value: url };
    } else if (newExerciseGifKind === "file" && newExerciseGifFileDataUrl) {
      gif = { kind: "file", value: newExerciseGifFileDataUrl };
    }
    // Mis en favori automatiquement : comme la modale d'ajout filtre
    // maintenant par défaut sur les favoris, un exercice tout juste créé
    // (donc pas encore favori) disparaissait de la liste dès la séance
    // suivante et donnait l'impression de ne pas avoir été enregistré -
    // bug remonté par Christine.
    const libEx = await Db.addLibraryExercise({ name: newExerciseName, type, gif, favorite: true });
    if (aiImportPickRowIndex !== null) {
      selectAiImportRowExercise(libEx);
      return;
    }
    if (swapTargetExerciseSessionId) {
      await swapExerciseInSession(swapTargetExerciseSessionId, libEx, newExerciseReps);
      return;
    }
    await addExerciseToSession(libEx, newExerciseReps);
  } catch (err) {
    console.error("[carnet-muscu] échec de l'ajout de l'exercice :", err);
    alert("Impossible d'enregistrer cet exercice (" + (err && err.message ? err.message : "erreur inconnue") + "). Si tu avais choisi une photo/gif volumineux, réessaie avec un lien ou sans gif.");
  }
}

// ---------- Progrès ----------

let progressSelectedLibId = null;
let progressShowTable = false;

async function renderProgressList(filterText) {
  const listEl = document.getElementById("progress-list");
  listEl.innerHTML = "";
  const allEx = await Db.getAllExerciseSessions();
  const counts = new Map(); // libraryExerciseId -> nombre de séances
  // Un exercice ajouté à une séance sans jamais avoir enregistré de poids
  // n'a rien à montrer dans le graphique de progression - inutile de
  // l'afficher dans la liste (remonté par Christine du 14/09/2026). Les
  // exercices au poids du corps ou à l'élastique (planche, montée de corde…)
  // ne suivent que des répétitions, jamais un poids - Christine ne veut pas
  // non plus les voir dans progrès, qui ne concerne que le suivi de charge
  // (précisé le 14/09/2026 : "pas besoin de mettre les exercices ... qui
  // n'ont pas de poids et que des reps").
  const hasDataByLib = new Set();
  for (const ex of allEx) {
    if (!ex.libraryExerciseId || isWeightlessType(ex.type)) continue;
    counts.set(ex.libraryExerciseId, (counts.get(ex.libraryExerciseId) || 0) + 1);
    const exHasData = (ex.rounds || []).some((r) => r.weight);
    if (exHasData) hasDataByLib.add(ex.libraryExerciseId);
  }
  // Nom actuel (pas celui enregistré au moment de l'ajout, qui peut être
  // périmé depuis un renommage dans la bibliothèque).
  const withNames = await Promise.all(
    [...counts.entries()]
      .filter(([libId]) => hasDataByLib.has(libId))
      .map(async ([libId, count]) => {
        const libEx = await Db.getLibraryExercise(libId);
        return libEx ? { libId, count, name: libEx.name } : null;
      })
  );
  const q = (filterText || "").trim().toLowerCase();
  // Tri alphabétique (à la demande de Christine du 14/09/2026) - avant,
  // c'était trié par nombre de séances décroissant, ce qui mélangeait
  // l'ordre à chaque nouvelle séance et rendait un exercice précis plus
  // difficile à retrouver dans une longue liste.
  const entries = withNames
    .filter(Boolean)
    .filter((v) => matchesSearch(v.name, q))
    .sort((a, b) => a.name.localeCompare(b.name, "fr", { sensitivity: "base" }))
    .map((v) => [v.libId, v]);

  if (entries.length === 0) {
    const empty = document.createElement("div");
    empty.className = "progress-empty";
    empty.textContent = hasDataByLib.size === 0
      ? "Pas encore d'historique - ajoute des séances pour voir ta progression ici."
      : "Aucun exercice ne correspond à cette recherche.";
    listEl.appendChild(empty);
    return;
  }

  for (const [libId, v] of entries) {
    const item = document.createElement("button");
    item.className = "progress-item";
    // Majuscule sur la première lettre seulement (voir capitalizeFirst) -
    // les noms du jeu de données sont en anglais tout minuscules.
    item.innerHTML = `
      <span class="progress-item-name">${escapeHtml(capitalizeFirst(v.name))}</span>
      <span class="progress-item-count">${v.count} séance${v.count > 1 ? "s" : ""}</span>
    `;
    item.addEventListener("click", () => openProgressDetail(libId, v.name));
    listEl.appendChild(item);
  }
}

async function openProgressDetail(libId, name) {
  progressSelectedLibId = libId;
  progressShowTable = false;
  document.getElementById("progress-detail-name").textContent = capitalizeFirst(name);
  document.getElementById("progress-list-wrap").hidden = true;
  document.getElementById("progress-detail-wrap").hidden = false;
  await renderProgressDetail();
}

function closeProgressDetail() {
  document.getElementById("progress-detail-wrap").hidden = true;
  document.getElementById("progress-list-wrap").hidden = false;
}

// Construit la série de points (date + valeur) pour un exercice : le poids
// total le plus lourd du jour pour barre/haltères, le nombre de répétitions
// cible pour poids du corps (aucune charge n'est suivie sur ce type-là).
async function buildProgressSeries(libId) {
  const [exSessions, sessions] = await Promise.all([
    Db.getExerciseSessionsByLibraryId(libId),
    Db.getAllSessions(),
  ]);
  const dateOf = new Map(sessions.map((s) => [s.id, s.date]));
  const points = [];
  for (const ex of exSessions) {
    const date = dateOf.get(ex.sessionId);
    if (!date) continue;
    if (isWeightlessType(ex.type)) {
      points.push({ date, value: ex.targetReps, unit: "reps" });
      continue;
    }
    // Poids du DERNIER tour renseigné de la séance (pas le plus lourd des
    // tours) - à la demande de Christine du 14/09/2026 : si elle a fait
    // plusieurs tours à des poids différents, c'est la charge du dernier
    // tour qui doit apparaître comme valeur du graphique de progression.
    // On garde quand même la liste de TOUS les poids de la séance
    // (allWeights, demande du 16/12/2026 : "si j'ai fait plusieurs poids
    // pendant une séance il faut le montrer") pour l'afficher à côté, sans
    // changer la valeur qui trace la ligne du graphique.
    let last = null;
    const allWeights = [];
    for (const round of ex.rounds || []) {
      // Voir le commentaire équivalent dans computeRecordWeightLabel : un
      // tour rempli hors ordre laisse des "trous" (undefined) dans le
      // tableau, qu'un for...of visite quand même.
      if (!round || !round.weight) continue;
      const total = ex.type === "barre"
        ? round.weight.bar + round.weight.added * 2
        : round.weight.perHand * 2;
      last = total;
      allWeights.push(total);
    }
    if (last !== null) points.push({ date, value: last, unit: "kg", allWeights });
  }
  points.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  return points;
}

function formatProgressValue(value, unit) {
  return unit === "kg" ? `${Math.round(value * 10) / 10} kg` : `${value} reps`;
}

// Liste des différents poids utilisés pendant une même séance (demande de
// Christine du 16/12/2026), ex. "60 kg → 65 kg → 70 kg" - retourne null s'il
// n'y en a qu'un seul (rien de plus à montrer que la valeur déjà affichée).
function formatWeightsOfDay(allWeights) {
  if (!allWeights || allWeights.length < 2) return null;
  const distinct = allWeights.filter((w, i) => i === 0 || w !== allWeights[i - 1]);
  if (distinct.length < 2) return null;
  return distinct.map((w) => `${Math.round(w * 10) / 10} kg`).join(" → ");
}

async function renderProgressDetail() {
  const body = document.getElementById("progress-detail-body");
  body.innerHTML = "";
  const points = await buildProgressSeries(progressSelectedLibId);

  if (points.length === 0) {
    const empty = document.createElement("div");
    empty.className = "progress-empty";
    empty.textContent = "Pas encore de charge ou de répétitions enregistrées pour cet exercice.";
    body.appendChild(empty);
    return;
  }

  const unit = points[points.length - 1].unit;
  const best = Math.max(...points.map((p) => p.value));
  const record = document.createElement("div");
  record.className = "progress-record";
  record.innerHTML = `<span class="l">Record</span><span class="n">${formatProgressValue(best, unit)}</span>`;
  body.appendChild(record);

  const toggleBtn = document.createElement("button");
  toggleBtn.className = "progress-table-toggle";
  toggleBtn.textContent = progressShowTable ? "Voir le graphique" : "Voir en tableau";
  toggleBtn.addEventListener("click", () => {
    progressShowTable = !progressShowTable;
    renderProgressDetail();
  });
  body.appendChild(toggleBtn);

  body.appendChild(progressShowTable ? buildProgressTable(points, unit) : buildProgressChart(points, unit));
}

function buildProgressTable(points, unit) {
  const table = document.createElement("table");
  table.className = "progress-table";
  // Colonne "poids du jour" uniquement pour la charge (kg), et seulement si
  // au moins une séance a eu plusieurs poids différents - sinon elle
  // n'ajouterait rien que la colonne "Charge" ne montre déjà.
  const anyMultiple = unit === "kg" && points.some((p) => formatWeightsOfDay(p.allWeights));
  const rows = points.slice().reverse().map((p) => {
    const extra = anyMultiple ? `<td>${formatWeightsOfDay(p.allWeights) || "-"}</td>` : "";
    return `<tr><td>${formatDateFr(p.date)}</td><td>${formatProgressValue(p.value, unit)}</td>${extra}</tr>`;
  }).join("");
  const extraHead = anyMultiple ? `<th>Poids du jour</th>` : "";
  table.innerHTML = `<thead><tr><th>Date</th><th>${unit === "kg" ? "Charge" : "Répétitions"}</th>${extraHead}</tr></thead><tbody>${rows}</tbody>`;
  return table;
}

// Petit graphique en ligne, dessiné à la main (pas de librairie externe) :
// une seule série donc pas de légende, marqueurs >= 8px avec liseré clair,
// valeur affichée directement sur le dernier point, infobulle au toucher sur
// chaque point (zone de contact agrandie pour rester facile à toucher).
function buildProgressChart(points, unit) {
  const wrap = document.createElement("div");
  wrap.className = "progress-chart-wrap";

  const W = 320, H = 160, padL = 8, padR = 8, padT = 22, padB = 22;
  const values = points.map((p) => p.value);
  let minV = Math.min(...values), maxV = Math.max(...values);
  if (minV === maxV) { minV -= 1; maxV += 1; }
  const spanV = maxV - minV;
  minV -= spanV * 0.12;
  maxV += spanV * 0.12;

  const n = points.length;
  const xAt = (i) => padL + (n === 1 ? (W - padL - padR) / 2 : (i / (n - 1)) * (W - padL - padR));
  const yAt = (v) => padT + (1 - (v - minV) / (maxV - minV)) * (H - padT - padB);

  const linePts = points.map((p, i) => `${xAt(i)},${yAt(p.value)}`).join(" ");
  const areaPts = `${xAt(0)},${H - padB} ${linePts} ${xAt(n - 1)},${H - padB}`;
  const lastX = xAt(n - 1), lastY = yAt(points[n - 1].value);
  const labelAbove = lastY > padT + 14;

  let svg = `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="Évolution ${unit === "kg" ? "de la charge" : "des répétitions"} pour cet exercice">`;
  svg += `<line x1="${padL}" y1="${H - padB}" x2="${W - padR}" y2="${H - padB}" stroke="var(--line)" stroke-width="1"/>`;
  svg += `<polygon points="${areaPts}" fill="var(--accent)" opacity="0.1"/>`;
  svg += `<polyline points="${linePts}" fill="none" stroke="var(--accent)" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>`;
  svg += `<text x="${xAt(0)}" y="${H - 4}" font-size="9" fill="var(--muted)" text-anchor="start">${formatDateFr(points[0].date)}</text>`;
  if (n > 1) {
    svg += `<text x="${xAt(n - 1)}" y="${H - 4}" font-size="9" fill="var(--muted)" text-anchor="end">${formatDateFr(points[n - 1].date)}</text>`;
  }
  points.forEach((p, i) => {
    svg += `<circle cx="${xAt(i)}" cy="${yAt(p.value)}" r="4" fill="var(--accent)" stroke="var(--surface)" stroke-width="2"/>`;
  });
  svg += `<text x="${lastX}" y="${labelAbove ? lastY - 10 : lastY + 16}" font-size="11" font-weight="600" fill="var(--ink)" text-anchor="middle">${formatProgressValue(points[n - 1].value, unit)}</text>`;
  svg += `</svg>`;
  wrap.innerHTML = svg;

  const tooltip = document.createElement("div");
  tooltip.className = "progress-tooltip";
  wrap.appendChild(tooltip);

  const svgEl = wrap.querySelector("svg");
  points.forEach((p, i) => {
    const hit = document.createElementNS("http://www.w3.org/2000/svg", "circle");
    hit.setAttribute("cx", xAt(i));
    hit.setAttribute("cy", yAt(p.value));
    hit.setAttribute("r", "14");
    hit.setAttribute("fill", "transparent");
    hit.style.cursor = "pointer";
    hit.addEventListener("pointerdown", (e) => {
      e.stopPropagation();
      const rect = svgEl.getBoundingClientRect();
      const scaleX = rect.width / W, scaleY = rect.height / H;
      const weightsOfDay = unit === "kg" ? formatWeightsOfDay(p.allWeights) : null;
      tooltip.textContent = weightsOfDay
        ? `${formatDateFr(p.date)} · ${weightsOfDay}`
        : `${formatDateFr(p.date)} · ${formatProgressValue(p.value, unit)}`;
      tooltip.style.left = `${xAt(i) * scaleX}px`;
      tooltip.style.top = `${Math.max(0, yAt(p.value) * scaleY - 8)}px`;
      tooltip.classList.add("show");
    });
    svgEl.appendChild(hit);
  });

  return wrap;
}

// ---------- Graphique "séances par mois" ----------
// Ouvert depuis la tuile "séances / mois" du journal, à la demande de
// Christine. Même style de graphique dessiné à la main (SVG, pas de
// librairie) que le graphique de progrès par exercice, mais en barres plutôt
// qu'en ligne (un compte par mois, pas une valeur continue).
async function openSessionsPerMonthChart() {
  const sessions = await Db.getAllSessions();
  const body = document.getElementById("sessions-chart-body");
  body.innerHTML = "";
  body.appendChild(buildSessionsPerMonthChart(sessions));
  document.getElementById("sessions-chart-modal").classList.add("open");
}

// 12 derniers mois glissants (y compris ceux à 0 séance, pour voir les trous),
// du plus ancien au plus récent.
function buildSessionsPerMonthChart(sessions) {
  const now = new Date();
  const months = [];
  for (let i = 11; i >= 0; i--) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    months.push({ year: d.getFullYear(), month: d.getMonth(), count: 0 });
  }
  for (const s of sessions) {
    const d = new Date(s.date + "T00:00:00");
    const m = months.find((mo) => mo.year === d.getFullYear() && mo.month === d.getMonth());
    if (m) m.count++;
  }

  const wrap = document.createElement("div");
  wrap.className = "progress-chart-wrap";

  if (sessions.length === 0) {
    wrap.innerHTML = `<div class="progress-empty">Pas encore de séance enregistrée.</div>`;
    return wrap;
  }

  const W = 320, H = 180, padL = 8, padR = 8, padT = 22, padB = 26;
  const maxCount = Math.max(1, ...months.map((m) => m.count));
  const n = months.length;
  const gap = 6;
  const barW = (W - padL - padR - gap * (n - 1)) / n;
  const xAt = (i) => padL + i * (barW + gap);
  const yAt = (v) => padT + (1 - v / maxCount) * (H - padT - padB);
  const labelFr = (m) => new Date(m.year, m.month, 1).toLocaleDateString("fr-FR", { month: "short" }).replace(".", "");

  let svg = `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="Nombre de séances par mois, 12 derniers mois">`;
  svg += `<line x1="${padL}" y1="${H - padB}" x2="${W - padR}" y2="${H - padB}" stroke="var(--line)" stroke-width="1"/>`;
  months.forEach((m, i) => {
    const x = xAt(i);
    const y = m.count > 0 ? yAt(m.count) : H - padB;
    const h = (H - padB) - y;
    svg += `<rect x="${x}" y="${y}" width="${barW}" height="${h}" rx="3" fill="var(--accent)" opacity="${m.count > 0 ? 1 : 0.15}"/>`;
    if (m.count > 0) {
      svg += `<text x="${x + barW / 2}" y="${y - 5}" font-size="10" font-weight="600" fill="var(--ink)" text-anchor="middle">${m.count}</text>`;
    }
    // Un mois sur deux affiché si 12 mois (sinon trop serré) - toujours le dernier.
    if (i % 2 === 0 || i === n - 1) {
      svg += `<text x="${x + barW / 2}" y="${H - 8}" font-size="9" fill="var(--muted)" text-anchor="middle">${labelFr(m)}</text>`;
    }
  });
  svg += `</svg>`;
  wrap.innerHTML = svg;
  return wrap;
}

// ---------- Export / import ----------
//
// L'app ne stocke rien en ligne (vie privée) : chaque appareil (téléphone,
// ordinateur...) a sa PROPRE copie locale des données, dans le stockage du
// navigateur. Un renommage ou un favori ajouté sur l'ordinateur n'apparaît
// donc jamais tout seul sur le téléphone, et inversement - ce sont deux
// bases séparées. L'export/import ci-dessous sert de pont manuel entre
// appareils : on exporte sur l'un, on transfère le fichier (AirDrop, mail...),
// on importe sur l'autre.

// Construit l'objet complet de sauvegarde (séances + bibliothèque) - utilisé
// à la fois par l'export en fichier JSON ci-dessous et par la synchronisation
// cloud (voir js/sync.js), pour ne pas dupliquer cette logique à deux
// endroits.
async function buildBackupPayload() {
  const sessions = await Db.getAllSessions();
  const fullSessions = [];
  for (const s of sessions) {
    const exs = await Db.getExerciseSessionsForSession(s.id);
    fullSessions.push({ ...s, exercises: exs });
  }
  const library = await Db.getAllLibraryExercises();
  // libraryTombstones : voir le commentaire sur Db.deleteLibraryExercise -
  // sans ça, un exercice supprimé (notamment un doublon) revient tout seul
  // au prochain import/synchro, puisque mergeBackupData ne supprime jamais
  // rien de lui-même.
  const libraryTombstones = await Db.getAllLibraryTombstones();
  return { version: 1, exportedAt: new Date().toISOString(), sessions: fullSessions, library, libraryTombstones };
}

async function exportSessions() {
  const data = await buildBackupPayload();
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `carnet-musculation-sauvegarde-${todayIso()}.json`;
  a.click();
  URL.revokeObjectURL(url);
}

// Importe un fichier exporté par exportSessions ci-dessus. Un import ne
// SUPPRIME jamais rien sur cet appareil : chaque séance/exercice de
// bibliothèque du fichier est ajouté s'il n'existe pas encore ici, ou mis à
// jour s'il existe déjà (même id) - ce qui est justement ce qu'il faut pour
// faire arriver un renommage ou un favori fait ailleurs. Accepte aussi
// l'ancien format d'export (un simple tableau de séances, sans bibliothèque).
// Fusionne un objet de sauvegarde (fichier importé OU récupéré du cloud, voir
// js/sync.js) dans la base locale. N'écrase et ne supprime jamais rien
// aveuglément : chaque séance/exercice de séance est ajouté ou mis à jour
// (même id), et un exercice de bibliothèque n'est remplacé que si sa version
// importée est plus récente (updatedAt) que celle déjà présente sur cet
// appareil - ce qui laisse un renommage ou un favori fait ailleurs (sur un
// autre appareil) arriver correctement sans perdre un changement plus récent
// fait ici. Retourne les compteurs, à afficher par l'appelant.
async function mergeBackupData(data) {
  // On coupe temporairement le hook de synchro automatique (voir Db._onWrite
  // dans js/db.js et js/sync.js) le temps de la fusion : sans ça, chaque
  // écriture faite ICI en train de recopier des données déjà reçues du
  // cloud programmerait un nouvel envoi automatique vers le cloud - un
  // aller-retour inutile (et, avec l'écoute en temps réel, potentiellement
  // une boucle). Couvre tous les appelants (import fichier, bouton
  // "Récupérer", écoute en temps réel), pas seulement l'un d'eux.
  const savedWriteHook = Db._onWrite;
  Db._onWrite = null;
  try {
    const sessions = Array.isArray(data) ? data : Array.isArray(data.sessions) ? data.sessions : [];
    const library = Array.isArray(data.library) ? data.library : [];
    const libraryTombstones = Array.isArray(data.libraryTombstones) ? data.libraryTombstones : [];

    // Applique d'abord les tombes reçues (voir Db.deleteLibraryExercise) -
    // AVANT les exercices de bibliothèque ci-dessous, pour qu'un exercice
    // supprimé ailleurs ne soit pas d'abord réimporté puis supprimé (ça
    // marcherait quand même, mais dans le mauvais ordre ça redéclencherait
    // un rendu/écriture inutile). Une tombe ne supprime ici que si elle est
    // plus récente que le dernier changement connu localement sur cet id
    // (même règle "le plus récent gagne" que pour le reste, avec le même
    // garde-fou anti-régression Db.recentLocalWriteTime) : si Christine a
    // recréé ou modifié cet exercice ICI après cette suppression-là ailleurs,
    // sa version locale l'emporte et n'est pas supprimée.
    let tombstoneCount = 0, tombstoneSkippedCount = 0;
    for (const t of libraryTombstones) {
      if (!t || !t.id || !t.deletedAt) continue;
      const localTombstone = await Db.getLibraryTombstone(t.id);
      if (localTombstone && localTombstone.deletedAt >= t.deletedAt) continue; // déjà connue, rien à faire
      const local = await Db.getLibraryExercise(t.id);
      const effectiveLocalLibUpdatedAt = Math.max((local && local.updatedAt) || 0, Db.recentLocalWriteTime(t.id));
      if (local && effectiveLocalLibUpdatedAt > t.deletedAt) {
        tombstoneSkippedCount++;
        continue; // modifié ici après cette suppression-là : on garde la version locale
      }
      if (local) await Db.deleteLibraryExerciseRecordOnly(t.id);
      await Db.recordLibraryTombstone(t.id, t.deletedAt);
      tombstoneCount++;
    }

    // Règle de fusion, identique pour séances / exercices de séance /
    // bibliothèque : on ne prend un enregistrement venu d'ailleurs (fichier
    // importé ou cloud) que s'il est plus récent que la version déjà présente
    // sur cet appareil (updatedAt). Sinon on le saute - la version locale est
    // gardée telle quelle. Objectif explicite de Christine (12/09/2026) :
    // "je ne veux pas perdre de données, ne jamais prendre les données en
    // cache ou en local [à la place d'une version plus récente]". On ne
    // supprime jamais rien ici (mergeBackupData n'efface jamais un
    // enregistrement absent du payload reçu - seul un vrai bouton
    // "supprimer" le fait). `{preserveTimestamp: true}` : on réapplique
    // l'horodatage d'origine de l'enregistrement reçu, pas "maintenant" -
    // sinon une prochaine fusion ne pourrait plus jamais départager deux
    // versions correctement (voir le commentaire sur updateSession, js/db.js).
    // `Db.recentLocalWriteTime(id)` : garde-fou supplémentaire (voir le
    // commentaire dans js/db.js) - on compare l'enregistrement reçu au PLUS
    // RÉCENT de l'horodatage lu en base et de celui d'une écriture directe
    // toute fraîche sur cet appareil, jamais à un seul des deux. Un
    // enregistrement reçu réellement plus récent est donc toujours appliqué
    // normalement (la fusion multi-appareils continue de fonctionner) ; seul
    // un enregistrement reçu qui semblerait "aussi récent ou plus vieux" à
    // cause d'une comparaison qui se serait trompée (deux écritures très
    // rapprochées, par exemple) est protégé. Corrige un bug réel constaté le
    // 13/09/2026 : un favori enlevé qui redevenait favori quelques secondes
    // plus tard, au moment précis où l'envoi automatique se déclenchait.
    let sessionCount = 0, sessionSkippedCount = 0, exerciseCount = 0, exerciseSkippedCount = 0;
    for (const s of sessions) {
      if (!s || !s.id) continue;
      const { exercises, ...sessionFields } = s;
      const localSession = await Db.getSession(s.id);
      const effectiveLocalUpdatedAt = Math.max(
        (localSession && localSession.updatedAt) || 0,
        Db.recentLocalWriteTime(s.id)
      );
      // Un enregistrement reçu SANS updatedAt (vieux fichier exporté avant
      // l'ajout de ce champ, ou JSON modifié à la main) était auparavant
      // toujours appliqué, même par-dessus une version locale plus récente -
      // la condition exigeait un `sessionFields.updatedAt` déjà vrai pour
      // déclencher la comparaison, donc son absence désactivait complètement
      // la protection au lieu de la faire jouer prudemment (trouvé en revue
      // de code le 14/09/2026). On compare maintenant à `|| 0` (un
      // enregistrement sans date est traité comme le plus ancien possible)
      // et on ne se fie plus qu'à l'EXISTENCE d'une version locale, jamais à
      // la simple présence d'un horodatage dessus.
      if (localSession && (sessionFields.updatedAt || 0) <= effectiveLocalUpdatedAt) {
        sessionSkippedCount++;
      } else {
        await Db.updateSession(sessionFields, { preserveTimestamp: true });
        sessionCount++;
      }
      for (const ex of exercises || []) {
        if (!ex || !ex.id) continue;
        const localEx = await Db.getExerciseSession(ex.id);
        const effectiveLocalExUpdatedAt = Math.max((localEx && localEx.updatedAt) || 0, Db.recentLocalWriteTime(ex.id));
        if (localEx && (ex.updatedAt || 0) <= effectiveLocalExUpdatedAt) {
          exerciseSkippedCount++;
          continue;
        }
        await Db.updateExerciseSession(ex, { preserveTimestamp: true });
        exerciseCount++;
      }
    }
    let libraryCount = 0, librarySkippedCount = 0;
    for (const libEx of library) {
      if (!libEx || !libEx.id) continue;
      // Ne réimporte pas un exercice que Christine a supprimé ICI depuis
      // (tombe locale plus récente que la version reçue) - sans ce test, un
      // exercice tout juste supprimé (doublon, erreur de saisie...)
      // reviendrait dès la prochaine synchro simplement parce que l'autre
      // appareil (ou le cloud) l'a encore dans son état.
      const tombstone = await Db.getLibraryTombstone(libEx.id);
      if (tombstone && tombstone.deletedAt >= (libEx.updatedAt || 0)) {
        librarySkippedCount++;
        continue;
      }
      const local = await Db.getLibraryExercise(libEx.id);
      const effectiveLocalLibUpdatedAt = Math.max((local && local.updatedAt) || 0, Db.recentLocalWriteTime(libEx.id));
      // Même correctif que pour les séances ci-dessus : un exercice reçu
      // sans updatedAt ne doit jamais écraser une version locale existante.
      if (local && (libEx.updatedAt || 0) <= effectiveLocalLibUpdatedAt) {
        librarySkippedCount++;
        continue;
      }
      await Db.updateLibraryExercise(libEx, { preserveTimestamp: true });
      // usageCount ne doit JAMAIS venir tel quel d'un appareil ou d'un
      // ancien instantané du cloud : c'est une valeur dérivée, qui ne peut
      // être fiable que recalculée depuis les VRAIES exerciseSessions
      // présentes ICI. Sans cette ligne, un compteur faux poussé par un
      // autre appareil (ou une vieille sauvegarde jamais repassée par la
      // migration migrateUsageCountsFromRealData) écrase la valeur
      // correcte à chaque synchro et y reste pour toujours, même si cet
      // appareil avait déjà le bon chiffre - cas réel signalé par Christine
      // le 12/09/2026 : "Kettlebell alternating renegade row" marqué comme
      // utilisé dans la bibliothèque, alors qu'il n'apparaît dans aucune
      // séance ni dans Progrès (qui, eux, comptent les vraies données).
      await recomputeLibraryUsageCount(libEx.id);
      libraryCount++;
    }

    await renderJournal(document.getElementById("journal-search").value);
    if (document.getElementById("view-library").classList.contains("active")) {
      await renderLibrary(document.getElementById("library-search").value);
    }
    return {
      sessionCount,
      sessionSkippedCount,
      exerciseCount,
      exerciseSkippedCount,
      libraryCount,
      librarySkippedCount,
      tombstoneCount,
      tombstoneSkippedCount,
      sessionsSeen: sessions.length,
      librarySeen: library.length,
    };
  } finally {
    Db._onWrite = savedWriteHook;
  }
}

async function importBackup(file) {
  let data;
  try {
    data = JSON.parse(await file.text());
  } catch (err) {
    alert("Ce fichier n'est pas une sauvegarde valide de cette app.");
    return;
  }
  const sessions = Array.isArray(data) ? data : Array.isArray(data.sessions) ? data.sessions : [];
  const library = Array.isArray(data.library) ? data.library : [];

  if (sessions.length === 0 && library.length === 0) {
    alert("Ce fichier ne contient ni séance ni exercice de bibliothèque à importer.");
    return;
  }
  if (!confirm(`Importer ${sessions.length} séance(s) et ${library.length} exercice(s) de bibliothèque depuis ce fichier ? Rien ne sera supprimé sur cet appareil, seulement ajouté ou mis à jour.`)) {
    return;
  }

  const { sessionCount, exerciseCount, libraryCount, librarySkippedCount } = await mergeBackupData(data);
  const skippedMsg = librarySkippedCount > 0
    ? ` (${librarySkippedCount} exercice(s) de bibliothèque déjà plus récents sur cet appareil ont été conservés tels quels)`
    : "";
  alert(`Import terminé : ${sessionCount} séance(s) et ${libraryCount} exercice(s) de bibliothèque mis à jour (${exerciseCount} exercice(s) de séance).${skippedMsg}`);
}

// ---------- Import de séance depuis une photo (lecture IA, voir js/ai.js) ----------
// À la demande de Christine (12/09/2026) : lire une photo (note manuscrite,
// capture d'écran d'un programme...) pour pré-remplir une séance à venir,
// sans jamais rien enregistrer avant qu'elle ait validé chaque ligne à
// l'écran. `aiImportDraft` garde l'état du brouillon en cours pendant que la
// modale est ouverte (rempli par openAiImportFlow, relu par confirmAiImport).
let aiImportDraft = null;

function setAiImportModalState(state) {
  // state : "loading" | "error" | "review"
  document.getElementById("ai-import-loading").hidden = state !== "loading";
  document.getElementById("ai-import-error").hidden = state !== "error";
  document.getElementById("ai-import-review").hidden = state !== "review";
  document.getElementById("ai-import-review-actions").hidden = state !== "review";
}

// Temps restant affiché pendant l'analyse (demande de Christine du
// 13/09/2026 : "c'est un peu long l'analyse d'une photo"). AI_IMPORT_
// ESTIMATED_SECONDS est une ESTIMATION approximative (pas une mesure réelle
// du temps de réponse de la fonction Firebase) - une fois ce délai écoulé
// sans réponse, on ne fait plus semblant de savoir combien de temps il
// reste et on affiche juste que ça continue.
const AI_IMPORT_ESTIMATED_SECONDS = 15;
let aiImportEtaTimer = null;

function startAiImportEtaCountdown() {
  const el = document.getElementById("ai-import-loading-eta");
  if (!el) return;
  let remaining = AI_IMPORT_ESTIMATED_SECONDS;
  const render = () => {
    el.textContent = remaining > 0
      ? `Temps restant estimé : environ ${remaining}s`
      : "Ça prend un peu plus longtemps que prévu, encore un instant…";
  };
  render();
  aiImportEtaTimer = setInterval(() => {
    remaining -= 1;
    render();
  }, 1000);
}

function stopAiImportEtaCountdown() {
  if (aiImportEtaTimer) {
    clearInterval(aiImportEtaTimer);
    aiImportEtaTimer = null;
  }
  const el = document.getElementById("ai-import-loading-eta");
  if (el) el.textContent = "";
}

async function openAiImportFlow(file) {
  aiImportDraft = null;
  setAiImportModalState("loading");
  document.getElementById("ai-import-modal").classList.add("open");
  startAiImportEtaCountdown();
  try {
    const [result, library] = await Promise.all([analyzeSessionPhoto(file), Db.getAllLibraryExercises()]);
    if (result.exercises.length === 0) {
      throw new Error("Aucun exercice n'a été reconnu sur cette photo. Réessaie avec une photo plus nette, ou ajoute la séance à la main.");
    }
    aiImportDraft = {
      title: "Séance importée",
      date: todayIso(),
      tours: result.tours,
      rows: result.exercises.map((ex) => {
        const candidates = matchLibraryExercises(ex.name, library);
        return {
          rawName: ex.name,
          reps: ex.reps || 10,
          note: ex.note || "",
          candidates,
          // Une correspondance n'est pré-cochée que si elle est quasi certaine
          // (nom identique une fois normalisé) - dans le doute, Christine
          // choisit elle-même plutôt que de valider un mauvais rattachement
          // sans le remarquer.
          selectedId: candidates[0] && normalizeForMatch(candidates[0].name) === normalizeForMatch(ex.name) ? candidates[0].id : "",
          excluded: false,
        };
      }),
    };
    renderAiImportReview();
    setAiImportModalState("review");
  } catch (err) {
    document.getElementById("ai-import-error-text").textContent = err.message || "Échec de la lecture de la photo.";
    setAiImportModalState("error");
  } finally {
    stopAiImportEtaCountdown();
  }
}

// Vignette GIF pour une ligne du brouillon d'import, comme quand on ajoute
// un exercice à la main (demande de Christine du 12/09/2026) - montre le
// GIF de l'exercice actuellement sélectionné dans le menu déroulant, ou un
// espace vide si rien n'est choisi ou si cet exercice n'a pas de GIF.
function aiImportRowGifHtml(row) {
  const selected = row.candidates.find((c) => c.id === row.selectedId);
  const gifUrl = selected ? gifUrlOf(selected) : null;
  return gifUrl
    ? `<img src="${gifUrl}" alt="" loading="lazy">`
    : `<div class="ai-import-row-noGif">pas de démonstration</div>`;
}

// Si l'IA n'a retrouvé aucune correspondance dans la bibliothèque (ou que
// Christine n'a rien choisi à la main), on ne bloque plus la création de la
// séance (à sa demande du 16/09/2026) : le nom lu sur la photo sera ajouté
// tel quel comme un tout nouvel exercice de bibliothèque, modifiable ensuite
// (matériel, gif...) depuis la fiche bibliothèque - voir confirmAiImport.
function aiImportRowSelectedNameHtml(row) {
  const selected = row.candidates.find((c) => c.id === row.selectedId);
  return selected
    ? `${escapeHtml(selected.name)} <span class="ai-import-row-selected-type">(${escapeHtml(typeLabel(selected.type))})</span>`
    : `<span class="ai-import-row-noselect">aucune correspondance - « ${escapeHtml(row.rawName)} » sera ajouté tel quel</span>`;
}

function renderAiImportReview() {
  document.getElementById("ai-import-title-input").value = aiImportDraft.title;
  document.getElementById("ai-import-date-input").value = aiImportDraft.date;
  document.getElementById("ai-import-tours-input").value = aiImportDraft.tours;
  const container = document.getElementById("ai-import-rows");
  container.innerHTML = aiImportDraft.rows
    .map((row, i) => {
      return `
        <div class="ai-import-row${row.excluded ? " excluded" : ""}" data-index="${i}">
          <div class="ai-import-row-raw">Lu sur la photo : <b>${escapeHtml(row.rawName)}</b>${row.note ? ` — ${escapeHtml(row.note)}` : ""}</div>
          <div class="ai-import-row-main">
            <div class="ai-import-row-gif" data-index="${i}">${aiImportRowGifHtml(row)}</div>
            <div class="ai-import-row-fields-wrap">
              <div class="ai-import-row-selected-name" data-index="${i}">${aiImportRowSelectedNameHtml(row)}</div>
              <button type="button" class="ghost-btn ai-import-row-pick-btn" data-index="${i}">🔍 choisir un exercice (gifs / filtres)</button>
              <div class="ai-import-row-fields">
                <input type="number" class="ai-import-row-reps" data-index="${i}" min="1" value="${row.reps}">
                <input type="text" class="ai-import-row-note" data-index="${i}" placeholder="note (optionnel)" value="${escapeHtml(row.note)}">
              </div>
            </div>
          </div>
          <label class="ai-import-row-exclude-label">
            <input type="checkbox" class="ai-import-row-exclude" data-index="${i}" ${row.excluded ? "checked" : ""}>
            ne pas importer cet exercice
          </label>
        </div>`;
    })
    .join("");
  container.querySelectorAll(".ai-import-row-pick-btn").forEach((el) =>
    el.addEventListener("click", () => openAiImportExercisePicker(Number(el.dataset.index)))
  );
  container.querySelectorAll(".ai-import-row-reps").forEach((el) =>
    el.addEventListener("input", (e) => {
      aiImportDraft.rows[Number(e.target.dataset.index)].reps = parseInt(e.target.value, 10) || 1;
    })
  );
  container.querySelectorAll(".ai-import-row-note").forEach((el) =>
    el.addEventListener("input", (e) => {
      aiImportDraft.rows[Number(e.target.dataset.index)].note = e.target.value;
    })
  );
  container.querySelectorAll(".ai-import-row-exclude").forEach((el) =>
    el.addEventListener("change", (e) => {
      const row = aiImportDraft.rows[Number(e.target.dataset.index)];
      row.excluded = e.target.checked;
      renderAiImportReview();
    })
  );
}

// Stepper +/- pour le nombre de tours du brouillon d'import (même logique
// que stepNewSessionTours pour la création manuelle d'une séance).
function stepAiImportTours(delta) {
  const input = document.getElementById("ai-import-tours-input");
  const min = parseInt(input.min, 10) || 1;
  const max = parseInt(input.max, 10) || 10;
  const next = Math.min(max, Math.max(min, (parseInt(input.value, 10) || min) + delta));
  input.value = next;
  aiImportDraft.tours = next;
}

async function confirmAiImport() {
  aiImportDraft.title = document.getElementById("ai-import-title-input").value.trim() || "Séance importée";
  aiImportDraft.date = document.getElementById("ai-import-date-input").value || todayIso();
  aiImportDraft.tours = parseInt(document.getElementById("ai-import-tours-input").value, 10) || 1;
  const included = aiImportDraft.rows.filter((r) => !r.excluded);
  if (included.length === 0) {
    alert("Toutes les lignes sont exclues - il n'y aurait aucun exercice dans cette séance.");
    return;
  }
  const library = await Db.getAllLibraryExercises();
  const session = await Db.addSession({
    date: aiImportDraft.date || todayIso(),
    title: aiImportDraft.title,
    tours: aiImportDraft.tours,
  });
  let order = 0;
  let unmatchedCount = 0;
  for (const row of included) {
    let libEx = row.selectedId ? library.find((e) => e.id === row.selectedId) : null;
    if (!libEx) {
      // Aucune correspondance retrouvée dans la bibliothèque (ou aucun choix
      // fait à la main) - à la demande de Christine du 16/09/2026, on ne
      // bloque plus la création de la séance : le nom lu sur la photo est
      // ajouté tel quel comme un tout nouvel exercice de bibliothèque, sur le
      // même principe que la création manuelle d'un exercice inconnu depuis
      // une séance. Modifiable ensuite (matériel, gif...) depuis la fiche
      // bibliothèque - voir applyMaterialTypeChange.
      libEx = await Db.addLibraryExercise({ name: frenchizeEquipmentWords(row.rawName), type: "inconnu", favorite: true });
      library.push(libEx);
      unmatchedCount++;
    }
    await Db.addExerciseSession({
      sessionId: session.id,
      libraryExerciseId: libEx.id,
      name: libEx.name,
      type: libEx.type,
      targetReps: row.reps,
      order: order++,
      rounds: [],
    });
    await bumpLibraryUsage(libEx.id);
  }
  document.getElementById("ai-import-modal").classList.remove("open");
  aiImportDraft = null;
  await renderJournal(document.getElementById("journal-search").value);
  const suffix = unmatchedCount > 0
    ? ` (${unmatchedCount} ajouté${unmatchedCount > 1 ? "s" : ""} tel${unmatchedCount > 1 ? "s" : ""} quel${unmatchedCount > 1 ? "s" : ""}, sans correspondance trouvée - modifiable depuis la bibliothèque)`
    : "";
  alert(`Séance créée avec ${included.length} exercice(s)${suffix} - il ne te reste plus qu'à la faire.`);
}

// ---------- Synchronisation cloud (voir js/sync.js) ----------

// Affiche la version du cache directement dans la modale de synchro (à la
// demande de Christine le 14/09/2026 : "comment je sais si je suis en
// v31 ?") - plus besoin du bouton de diagnostic pour vérifier qu'une mise à
// jour a bien été récupérée après avoir fermé/rouvert l'appli.
async function renderAppVersionLabel() {
  const el = document.getElementById("app-version-label");
  if (!el) return;
  if (!("caches" in window)) {
    el.textContent = "";
    return;
  }
  try {
    const keys = await caches.keys();
    const appCache = keys.find((k) => /^carnet-muscu-v\d+$/.test(k));
    el.textContent = appCache ? `Version installée : ${appCache.replace("carnet-muscu-", "")}` : "";
  } catch (err) {
    el.textContent = "";
  }
}

function renderSyncSection() {
  const code = getSyncCode();
  document.getElementById("sync-setup").hidden = !!code;
  document.getElementById("sync-enter-code-field").hidden = true;
  document.getElementById("sync-active").hidden = !code;
  if (code) {
    document.getElementById("sync-code-display").textContent = code;
    const last = getLastSyncLabel();
    document.getElementById("sync-last-label").textContent = last
      ? `Dernière synchro sur cet appareil : ${last}`
      : "Pas encore synchronisé depuis cet appareil.";
  }
  renderAppVersionLabel();
}

// Enveloppe un bouton de sync : désactive pendant l'appel (les allers-retours
// réseau prennent un instant), et affiche toute erreur clairement plutôt que
// de rester bloqué en silence - même logique que pour l'ajout d'exercice.
async function withSyncButton(btn, label, fn) {
  const original = btn.textContent;
  btn.disabled = true;
  btn.textContent = label;
  try {
    await fn();
  } catch (err) {
    console.error("[carnet-muscu] échec de synchronisation :", err);
    alert(err && err.message ? err.message : "Échec de la synchronisation (vérifie ta connexion).");
  } finally {
    btn.disabled = false;
    btn.textContent = original;
    renderSyncSection();
  }
}

// ---------- Câblage des événements et démarrage ----------

// Cable un ecouteur seulement si l'element existe. Avant ce garde-fou, un
// seul id manquant (typiquement une page HTML restee en cache pendant qu'un
// nouveau js/app.js a deja ete recupere) faisait planter tout le reste de
// init() d'un coup - plus aucun bouton de l'appli ne repondait, y compris
// ouvrir une seance, alors que le probleme venait d'un seul champ. Chaque
// petit bug de cablage reste desormais isole a la fonctionnalite concernee.
function on(id, event, handler) {
  const el = document.getElementById(id);
  if (el) el.addEventListener(event, handler);
  else console.warn(`[carnet-muscu] élément #${id} introuvable - vérifie que la page est à jour (ferme et rouvre l'appli).`);
}

// Outil de diagnostic temporaire (13/09/2026) : Christine a l'impression que
// des exercices favoris disparaissent, et qu'un favori enlevé revient tout
// seul, sans pouvoir ouvrir la console de son téléphone pour vérifier
// elle-même ce qu'il y a réellement dans sa bibliothèque. Affiche à l'écran :
// le nombre réel de favoris, et surtout les doublons de noms (deux
// enregistrements différents pour le même exercice, l'un favori et l'autre
// non, ce qui donnerait exactement l'impression d'un favori qui "revient" -
// on agirait alors sur l'un des deux sans le savoir). À retirer une fois le
// problème élucidé.
// Formate un horodatage en "il y a Xs/min/h" - pour voir d'un coup d'œil si
// un enregistrement vient d'être réécrit (quelques secondes) ou date de
// bien avant le test en cours (plusieurs jours) - ça distingue "quelque
// chose vient de réécrire cette valeur" de "cette valeur n'a en fait jamais
// bougé".
function agoLabel(ts) {
  if (!ts) return "jamais";
  const diffMs = Date.now() - ts;
  const s = Math.round(diffMs / 1000);
  if (s < 60) return `il y a ${s}s`;
  const m = Math.round(s / 60);
  if (m < 60) return `il y a ${m}min`;
  const h = Math.round(m / 60);
  if (h < 48) return `il y a ${h}h`;
  return `il y a ${Math.round(h / 24)}j`;
}

async function diagnoseFavorites() {
  const all = await Db.getAllLibraryExercises();
  const favs = all.filter((ex) => ex.favorite);
  const byName = new Map();
  for (const ex of all) {
    const key = ex.name.trim().toLowerCase();
    if (!byName.has(key)) byName.set(key, []);
    byName.get(key).push(ex);
  }
  const dupes = [...byName.values()].filter((group) => group.length > 1);
  const code = typeof getSyncCode === "function" ? getSyncCode() : null;
  let cacheVersion = "inconnue";
  try {
    const keys = await caches.keys();
    cacheVersion = keys.join(", ") || "(aucun cache)";
  } catch (err) {
    // pas grave, juste informatif
  }
  let msg = `Version de l'appli (cache) : ${cacheVersion}\nSynchro cloud : ${code ? "activée" : "désactivée"}${code ? " (dernier envoi : " + (getLastSyncLabel ? getLastSyncLabel() : "?") + ")" : ""}\n\n`;
  msg += `${all.length} exercices au total dans la bibliothèque, dont ${favs.length} en favori.`;
  if (dupes.length > 0) {
    msg += `\n\n⚠️ ${dupes.length} nom(s) en double (deux fiches différentes pour le même exercice) :\n`;
    msg += dupes
      .slice(0, 10)
      .map((group) => `- « ${group[0].name} » : ${group.map((e) => `${e.id} (favori: ${e.favorite ? "oui" : "non"})`).join(" / ")}`)
      .join("\n");
    if (dupes.length > 10) msg += `\n… et ${dupes.length - 10} de plus.`;
  } else {
    msg += "\n\nAucun doublon de nom trouvé.";
  }
  msg += `\n\nFavoris actuels (dernière écriture) :\n${
    favs
      .map((e) => {
        const recent = Db.recentLocalWriteTime ? Db.recentLocalWriteTime(e.id, 3600000) : 0;
        const recentTag = recent ? " [écrit sur cet appareil " + agoLabel(recent) + "]" : "";
        return `- ${e.name} (${e.id}) - MAJ ${agoLabel(e.updatedAt)}, utilisé ${e.usageCount || 0}×${recentTag}`;
      })
      .join("\n") || "(aucun)"
  }`;
  alert(msg);
  console.log("[diagnostic favoris]", { total: all.length, favCount: favs.length, dupes, favs });
}

// Diagnostic de la taille de la sauvegarde cloud (16/12/2026) : Christine a
// eu l'erreur "sauvegarde trop volumineuse" en cliquant sur « Forcer l'envoi
// maintenant » (voir pushBackupToCloud dans js/sync.js), mais sans le nom de
// l'exercice fautif dans le message ("En cause probable : ..."). Ce message
// ne nomme un coupable QUE quand il s'agit d'un gif "fichier" (base64) sur un
// exercice de bibliothèque - si le dépassement vient d'ailleurs (une note trop
// longue, beaucoup de séances accumulées, un gif attaché autrement...), rien
// ne s'affiche, ce qui est exactement le cas qu'elle a rencontré. Ce
// diagnostic liste, triées du plus lourd au plus léger, les séances ET les
// exercices de bibliothèque qui pèsent le plus dans la sauvegarde envoyée au
// cloud (la même que pushBackupToCloud construit), pour trouver le vrai
// responsable sans avoir à deviner.
async function diagnoseSyncPayloadSize() {
  const payload = await buildCloudSyncPayload();
  const sizeOfKo = (obj) => Math.round(new Blob([JSON.stringify(obj)]).size / 1024);
  const totalKo = sizeOfKo(payload);
  const sessionRows = (payload.sessions || [])
    .map((s) => ({ label: `${formatDateFr(s.date)} - ${s.title || "(sans titre)"}`, ko: sizeOfKo(s) }))
    .sort((a, b) => b.ko - a.ko)
    .slice(0, 5);
  const libraryRows = (payload.library || [])
    .map((ex) => ({
      label: ex.name + (ex.gif && ex.gif.kind === "file" ? " (gif en fichier)" : ""),
      ko: sizeOfKo(ex),
    }))
    .sort((a, b) => b.ko - a.ko)
    .slice(0, 5);
  let msg = `Taille de la sauvegarde envoyée au cloud : ${totalKo} Ko (limite Firestore : environ 900 Ko).\n\n`;
  msg += "Séances les plus lourdes :\n" + (sessionRows.map((r) => `- ${r.label} : ${r.ko} Ko`).join("\n") || "(aucune)");
  msg += "\n\nExercices de bibliothèque les plus lourds :\n" + (libraryRows.map((r) => `- ${r.label} : ${r.ko} Ko`).join("\n") || "(aucun)");
  alert(msg);
  console.log("[diagnostic taille sauvegarde]", { totalKo, sessionRows, libraryRows, payload });
}

// Fusionne les doublons de bibliothèque (même nom) - à la demande de
// Christine du 16/12/2026 : "j'ai 2 kettlebell alternating renegade row, tu
// peux garder celui avec le gif/image moins lourd et remplacer qui était
// lourd dans les séances qui l'utilisaient". Généralisé à tous les doublons
// de nom plutôt que câblé sur un seul exercice, pour servir aussi la
// prochaine fois (diagnoseFavorites en a déjà signalé d'autres par le passé,
// ex. "Back squat").
//
// Pour chaque groupe de doublons : garde la fiche la plus légère (taille
// JSON, gif/image inclus), reporte vers elle l'historique des séances qui
// utilisaient les autres (Db.getExerciseSessionsByLibraryId +
// updateExerciseSession), cumule leur nombre d'utilisations et leur statut
// favori sur la fiche gardée, puis supprime les autres (Db.deleteLibraryExercise,
// qui pose une tombe pour que la synchro ne les ramène pas - voir ce
// commentaire plus haut dans js/db.js). Une confirmation par groupe, avec le
// détail des tailles, avant toute suppression.
async function mergeLibraryDuplicates() {
  const all = await Db.getAllLibraryExercises();
  const byName = new Map();
  for (const ex of all) {
    const key = ex.name.trim().toLowerCase();
    if (!byName.has(key)) byName.set(key, []);
    byName.get(key).push(ex);
  }
  const groups = [...byName.values()].filter((g) => g.length > 1);
  if (groups.length === 0) {
    alert("Aucun doublon de nom trouvé dans la bibliothèque.");
    return;
  }
  const sizeOfKo = (ex) => Math.round(new Blob([JSON.stringify(ex)]).size / 1024);
  let anyMerged = false;
  for (const group of groups) {
    const withSize = group.map((ex) => ({ ex, ko: sizeOfKo(ex) })).sort((a, b) => a.ko - b.ko);
    const keeper = withSize[0].ex;
    const losers = withSize.slice(1);
    const detail = withSize.map((w) => `${w.ko} Ko${w.ex === keeper ? " (gardée)" : ""}`).join(", ");
    const ok = confirm(
      `« ${keeper.name} » a ${group.length} fiches dans la bibliothèque : ${detail}.\n\n` +
        `Garder la plus légère, reporter vers elle l'historique des séances des autres, puis supprimer les autres ?`
    );
    if (!ok) continue;
    let movedSessions = 0;
    for (const { ex: loser } of losers) {
      const exs = await Db.getExerciseSessionsByLibraryId(loser.id);
      for (const es of exs) {
        await Db.updateExerciseSession({ ...es, libraryExerciseId: keeper.id });
        movedSessions++;
      }
      // !! plutôt que || seul : si ni l'un ni l'autre n'avait de champ
      // "favorite", keeper.favorite||loser.favorite vaut `undefined` (pas
      // `false`), et Firestore refuse un champ valant littéralement
      // `undefined` lors de la synchro (voir le commentaire sur `sanitized`
      // dans pushBackupToCloud, js/sync.js) - erreur rencontrée par Christine
      // juste après une fusion de doublons.
      keeper.favorite = !!(keeper.favorite || loser.favorite);
      keeper.usageCount = (keeper.usageCount || 0) + (loser.usageCount || 0);
      await Db.deleteLibraryExercise(loser.id);
    }
    await Db.updateLibraryExercise(keeper);
    anyMerged = true;
    alert(`« ${keeper.name} » : ${losers.length} doublon(s) supprimé(s), ${movedSessions} séance(s) reportée(s) vers la fiche gardée (${withSize[0].ko} Ko).`);
  }
  if (anyMerged) {
    await renderJournal(document.getElementById("journal-search").value);
    if (document.getElementById("view-library").classList.contains("active")) {
      await renderLibrary(document.getElementById("library-search").value);
    }
  }
}

// Migration ponctuelle (une seule fois par appareil) : les exercices déjà
// utilisés dans une séance AVANT ce correctif (comme "Hip Thrust" chez
// Christine) n'avaient jamais été marqués favoris automatiquement - ils
// disparaissaient donc de la modale d'ajout, filtrée par défaut sur les
// favoris. On les rattrape ici une fois pour toutes.
async function migrateFavoritesForAlreadyUsedExercises() {
  const FLAG = "carnet-muscu-migrated-fav-used-v1";
  if (localStorage.getItem(FLAG)) return;
  try {
    const all = await Db.getAllLibraryExercises();
    for (const ex of all) {
      if ((ex.usageCount || 0) > 0 && !ex.favorite) {
        ex.favorite = true;
        await Db.updateLibraryExercise(ex);
      }
    }
  } catch (err) {
    console.error("[carnet-muscu] échec de la migration des favoris :", err);
  }
  localStorage.setItem(FLAG, "1");
}

// Corrige une fois pour toutes les compteurs "utilisé X×" déjà faussés par
// l'ancien système (incrémenté à l'ajout, jamais corrigé si on changeait
// d'exercice ou le supprimait avant d'avoir fait un tour - voir
// recomputeLibraryUsageCount ci-dessus). Exemple réel signalé par Christine :
// "Band bent-over hip extension" marqué utilisé alors qu'elle ne l'avait
// jamais réellement fait. Recalcule tout depuis les vraies exerciseSessions,
// une seule fois par appareil (comme migrateFavoritesForAlreadyUsedExercises).
// -v2 (14/09/2026) : mergeBackupData() écrasait ce compteur avec la valeur
// reçue d'un autre appareil ou d'une vieille sauvegarde cloud, sans jamais
// le recalculer - un compteur faux pouvait donc revenir après une synchro
// même une fois corrigé ici (cas réel : "Kettlebell alternating renegade
// row" marqué utilisé alors qu'absent de Progrès et de toute séance). La
// synchro est corrigée séparément pour ne plus jamais recopier ce champ tel
// quel ; ce -v2 fait tourner une dernière fois ce recalcul général pour
// rattraper les compteurs déjà faussés sur cet appareil avant ce correctif.
async function migrateUsageCountsFromRealData() {
  const FLAG = "carnet-muscu-migrated-usage-recompute-v2";
  if (localStorage.getItem(FLAG)) return;
  try {
    const allExerciseSessions = await Db.getAllExerciseSessions();
    const counts = new Map();
    for (const es of allExerciseSessions) {
      if (!es.libraryExerciseId) continue;
      counts.set(es.libraryExerciseId, (counts.get(es.libraryExerciseId) || 0) + 1);
    }
    const all = await Db.getAllLibraryExercises();
    for (const ex of all) {
      const real = counts.get(ex.id) || 0;
      if ((ex.usageCount || 0) !== real) {
        ex.usageCount = real;
        await Db.updateLibraryExercise(ex);
      }
    }
  } catch (err) {
    console.error("[carnet-muscu] échec de la migration des compteurs d'utilisation :", err);
  }
  localStorage.setItem(FLAG, "1");
}

// Comble les "trous" déjà présents dans des tableaux `rounds` existants
// (voir le correctif de saveRound ci-dessus, et le commentaire v54 sur
// `ex.rounds[index] = ...`) : cette migration corrige les séances DÉJÀ
// enregistrées avant ce correctif, sur cet appareil comme sur les données
// reçues par synchro d'un autre appareil resté sur une ancienne version.
// Sans elle, une séance déjà "trouée" continuerait de faire échouer son
// envoi vers Firestore ("Unsupported field value: undefined", découvert le
// 21/09/2026) même après la mise à jour de l'appli.
async function migrateFillRoundHoles() {
  const FLAG = "carnet-muscu-migrated-round-holes-v1";
  if (localStorage.getItem(FLAG)) return;
  try {
    const allExerciseSessions = await Db.getAllExerciseSessions();
    for (const es of allExerciseSessions) {
      if (!Array.isArray(es.rounds) || es.rounds.length === 0) continue;
      let hadHole = false;
      for (let i = 0; i < es.rounds.length; i++) {
        if (es.rounds[i] === undefined) {
          es.rounds[i] = null;
          hadHole = true;
        }
      }
      if (hadHole) await Db.updateExerciseSession(es);
    }
  } catch (err) {
    console.error("[carnet-muscu] échec de la migration des trous de tours :", err);
  }
  localStorage.setItem(FLAG, "1");
}

// Le geste de retour (balayage, ou bouton retour Android) déclenche un
// "popstate".
//
// Jusqu'au 16/12/2026, on ignorait quel écran était visé et on rouvrait
// toujours le journal (demande du 14/09/2026 : empêcher le geste de fermer
// l'appli). Christine a ensuite demandé l'inverse : revenir à l'écran
// précédent, pas systématiquement à l'accueil. On utilise donc l'état
// (`e.state.view`) que goTo() a empilé pour chaque écran traversé, et on ne
// retombe sur le journal que lorsque cet historique interne est épuisé
// (`e.state` vaut alors `null` : sans ce repli, le geste suivant fermerait
// directement l'appli).
//
// Christine a aussi signalé le 21/09/2026 que "le retour arrière ne
// fonctionne plus" : les fenêtres (fiche d'exercice, ajout, import IA,
// graphique...) s'ouvrent/se ferment avec une classe CSS "open" sur leur
// modal-backdrop, sans passer par goTo() - popstate ne les fermait donc
// jamais, et rouvrir le journal en dessous semblait ne rien faire puisque la
// fenêtre restait au-dessus. On ferme donc d'abord une fenêtre ouverte s'il y
// en a une (sans changer d'écran), et on réempile l'écran courant : ouvrir
// cette fenêtre n'avait pas empilé d'entrée, donc la refermer en a quand même
// "dépilé" une (celle de l'écran en dessous) qu'il faut restituer pour que le
// balayage suivant navigue vraiment en arrière au lieu de retomber ici une
// deuxième fois.
window.addEventListener("popstate", async (e) => {
  const openModal = document.querySelector(".modal-backdrop.open");
  if (openModal) {
    openModal.classList.remove("open");
    if (openModal.id === "ai-import-modal") aiImportDraft = null;
    history.pushState({ view: currentViewName() }, "", location.pathname);
    return;
  }
  if (e.state && e.state.view) {
    switchView(e.state.view);
    return;
  }
  await renderJournal();
  switchView("journal");
  history.pushState({ view: "journal" }, "", location.pathname);
});

async function init() {
  await Db.init();
  await migrateFavoritesForAlreadyUsedExercises();
  await migrateUsageCountsFromRealData();
  await migrateFillRoundHoles();
  wireRestTimerBar();
  seedPublicLibraryIfNeeded()
    .then(() => migrateLibraryMaterialTypes())
    .then(() => migrateFrenchizeExerciseNames())
    .then(() => {
    // Une fois l'import (et la reclassification matériel / traduction des
    // noms) terminés, on rafraîchit la bibliothèque si elle est affichée
    // (premier lancement avec connexion, ou mise à jour de l'appli sur un
    // appareil qui avait déjà sa bibliothèque importée).
    if (document.getElementById("view-library").classList.contains("active")) {
      renderLibrary(document.getElementById("library-search").value);
    }
  });

  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("sw.js").catch(() => {});
  }

  document.querySelectorAll('.navitem[data-nav="journal"]').forEach((btn) =>
    btn.addEventListener("click", async () => {
      await renderJournal();
      goTo("journal");
    })
  );
  document.querySelectorAll('.navitem[data-nav="library"]').forEach((btn) =>
    btn.addEventListener("click", async () => {
      await renderLibrary();
      goTo("library");
    })
  );
  document.querySelectorAll('.navitem[data-nav="add"]').forEach((btn) =>
    btn.addEventListener("click", openNewSessionForm)
  );
  document.querySelectorAll('.navitem[data-nav="progress"]').forEach((btn) =>
    btn.addEventListener("click", async () => {
      closeProgressDetail();
      await renderProgressList(document.getElementById("progress-search").value);
      goTo("progress");
    })
  );
  on("progress-search", "input", (e) => renderProgressList(e.target.value));
  on("progress-back-btn", "click", closeProgressDetail);
  // Cache l'infobulle du graphique de progrès si on touche ailleurs que le
  // graphique (un seul écouteur, jamais recréé, pour ne pas en accumuler à
  // chaque affichage du graphique).
  document.addEventListener("pointerdown", (e) => {
    if (!e.target.closest(".progress-chart-wrap")) {
      document.querySelectorAll(".progress-tooltip.show").forEach((t) => t.classList.remove("show"));
    }
  });
  document.querySelectorAll("[data-go='journal']").forEach((btn) =>
    btn.addEventListener("click", async () => {
      await renderJournal();
      goTo("journal");
    })
  );
  on("create-session-btn", "click", createSession);
  on("new-session-tours-minus", "click", () => stepNewSessionTours(-1));
  on("new-session-tours-plus", "click", () => stepNewSessionTours(1));
  on("session-tours-minus", "click", () => stepSessionTours(-1));
  on("session-tours-plus", "click", () => stepSessionTours(1));
  on("duplicate-session-btn", "click", () => {
    if (currentSessionId) duplicateSession(currentSessionId);
  });
  on("delete-session-btn", "click", async () => {
    const session = await Db.getSession(currentSessionId);
    if (!session) return;
    if (!confirm(`Supprimer la séance « ${session.title} » du ${formatDateFr(session.date)} ? Cette action est définitive.`)) return;
    const affectedIds = (await Db.getExerciseSessionsForSession(currentSessionId)).map((e) => e.libraryExerciseId).filter(Boolean);
    await Db.deleteSession(currentSessionId);
    for (const id of new Set(affectedIds)) await recomputeLibraryUsageCount(id);
    await renderJournal();
    goTo("journal");
  });
  on("library-search", "input", (e) => renderLibrary(e.target.value));
  on("add-library-exercise-btn", "click", openLibraryAddModal);
  on("cancel-add-library-btn", "click", closeLibraryAddModal);
  on("confirm-add-library-btn", "click", confirmAddLibraryExercise);
  on("close-library-detail-btn", "click", closeLibraryDetail);
  document.querySelectorAll("#lib-new-gif-kind button").forEach((btn) => {
    btn.addEventListener("click", () => {
      libNewGifKind = btn.dataset.val;
      document.querySelectorAll("#lib-new-gif-kind button").forEach((b) => b.classList.toggle("sel", b === btn));
      document.getElementById("lib-new-gif-link-field").hidden = libNewGifKind !== "link";
      document.getElementById("lib-new-gif-file-field").hidden = libNewGifKind !== "file";
    });
  });
  on("lib-new-gif-file", "change", (e) => {
    const file = e.target.files[0];
    if (!file) { libNewGifFileDataUrl = null; return; }
    const reader = new FileReader();
    reader.onload = () => { libNewGifFileDataUrl = reader.result; };
    reader.readAsDataURL(file);
  });
  // Même principe pour le gif d'un tout nouvel exercice créé depuis une
  // séance (à la demande de Christine) - jusqu'ici on ne pouvait choisir un
  // gif qu'en passant par la bibliothèque.
  document.querySelectorAll("#new-exercise-gif-kind button").forEach((btn) => {
    btn.addEventListener("click", () => {
      newExerciseGifKind = btn.dataset.val;
      document.querySelectorAll("#new-exercise-gif-kind button").forEach((b) => b.classList.toggle("sel", b === btn));
      document.getElementById("new-exercise-gif-link-field").hidden = newExerciseGifKind !== "link";
      document.getElementById("new-exercise-gif-file-field").hidden = newExerciseGifKind !== "file";
    });
  });
  on("new-exercise-gif-file", "change", (e) => {
    const file = e.target.files[0];
    if (!file) { newExerciseGifFileDataUrl = null; return; }
    const reader = new FileReader();
    reader.onload = () => { newExerciseGifFileDataUrl = reader.result; };
    reader.readAsDataURL(file);
  });
  on("add-exercise-btn", "click", openExerciseModal);
  on("cancel-add-exercise-btn", "click", closeExerciseModal);
  on("confirm-add-exercise-btn", "click", confirmAddExerciseFromModal);
  on("exercise-search-input", "input", (e) => searchExercisesInModal(e.target.value));
  on("new-exercise-reps-minus", "click", () => {
    newExerciseReps = Math.max(1, newExerciseReps - 1);
    document.getElementById("new-exercise-reps-value").textContent = newExerciseReps;
  });
  on("new-exercise-reps-plus", "click", () => {
    newExerciseReps = newExerciseReps + 1;
    document.getElementById("new-exercise-reps-value").textContent = newExerciseReps;
  });
  on("journal-search", "input", (e) => renderJournal(e.target.value));
  on("diagnose-fav-btn", "click", diagnoseFavorites);
  on("export-btn", "click", exportSessions);
  on("import-btn", "click", () => {
    document.getElementById("import-file-input").click();
  });
  on("import-file-input", "change", async (e) => {
    const file = e.target.files[0];
    e.target.value = ""; // pour pouvoir réimporter le même fichier plus tard si besoin
    if (file) await importBackup(file);
  });
  // Import de séance depuis une photo, lue par IA (voir js/ai.js) - entrée
  // (bouton + input file sur l'accueil) retirée à la demande de Christine du
  // 16/12/2026 ("je ne l'utilise plus") ; les écouteurs de la modale restent
  // câblés mais ne sont plus jamais déclenchés.
  on("close-ai-import-modal-btn", "click", () => {
    document.getElementById("ai-import-modal").classList.remove("open");
    aiImportDraft = null;
  });
  on("ai-import-cancel-btn", "click", () => {
    document.getElementById("ai-import-modal").classList.remove("open");
    aiImportDraft = null;
  });
  on("ai-import-confirm-btn", "click", confirmAiImport);
  on("ai-import-tours-minus", "click", () => stepAiImportTours(-1));
  on("ai-import-tours-plus", "click", () => stepAiImportTours(1));
  // Modale Paramètres (16/12/2026) : regroupe la synchronisation (fusionnée
  // ici depuis sa propre modale/icône le 16/12/2026, "la synchro doit être
  // dans les paramètres"), l'export/import de sauvegarde et les diagnostics,
  // tous retirés de l'accueil pour ne pas l'encombrer - une seule icône ⚙.
  on("open-settings-modal-btn", "click", () => {
    renderSyncSection();
    document.getElementById("settings-modal").classList.add("open");
  });
  on("close-settings-modal-btn", "click", () => {
    document.getElementById("settings-modal").classList.remove("open");
  });
  on("diagnose-sync-size-btn", "click", diagnoseSyncPayloadSize);
  on("merge-duplicates-btn", "click", mergeLibraryDuplicates);
  // Graphique "séances par mois" (à la demande de Christine, en cliquant sur
  // la tuile correspondante du journal).
  on("stat-month-tile", "click", openSessionsPerMonthChart);
  on("close-sessions-chart-btn", "click", () => {
    document.getElementById("sessions-chart-modal").classList.remove("open");
  });
  // Synchro automatique dès qu'un code est déjà configuré au chargement de
  // l'appli (à la demande de Christine : "toujours à jour", en temps réel,
  // tant que l'appli est ouverte au premier plan - voir js/sync.js).
  if (getSyncCode()) {
    Db._onWrite = scheduleAutoPush;
    startRealtimeSync();
  }
  renderSyncSection();
  on("sync-create-code-btn", "click", async () => {
    setSyncCode(generateSyncCode());
    Db._onWrite = scheduleAutoPush;
    startRealtimeSync();
    renderSyncSection();
    // Envoi immédiat des données déjà présentes sur cet appareil, pour que
    // l'autre appareil trouve tout de suite quelque chose en collant le code
    // - avant, il fallait cliquer manuellement sur "Sauvegarder".
    try {
      await pushBackupToCloud();
      renderSyncSection();
    } catch (err) {
      console.error("[carnet-muscu] échec de l'envoi initial :", err);
    }
    alert("Code créé et tes données envoyées dans le cloud. Colle ce code dans « J'ai déjà un code » sur ton autre appareil : la synchronisation se fera ensuite automatiquement, tant que l'appli est ouverte sur les deux appareils.");
  });
  on("sync-enter-code-btn", "click", () => {
    document.getElementById("sync-code-input").value = "";
    document.getElementById("sync-enter-code-field").hidden = false;
    document.getElementById("sync-code-input").focus();
  });
  on("sync-cancel-code-btn", "click", () => {
    document.getElementById("sync-enter-code-field").hidden = true;
  });
  on("sync-confirm-code-btn", "click", () => {
    const code = document.getElementById("sync-code-input").value.trim();
    if (!code) return;
    setSyncCode(code);
    Db._onWrite = scheduleAutoPush;
    startRealtimeSync();
    renderSyncSection();
  });
  on("sync-copy-code-btn", "click", async () => {
    const code = getSyncCode();
    if (!code) return;
    try {
      await navigator.clipboard.writeText(code);
      alert("Code copié.");
    } catch {
      prompt("Copie ce code manuellement :", code);
    }
  });
  on("sync-push-btn", "click", (e) => withSyncButton(e.target, "Envoi…", async () => {
    await pushBackupToCloud();
    alert("Sauvegarde envoyée dans le cloud.");
  }));
  on("sync-pull-btn", "click", (e) => withSyncButton(e.target, "Récupération…", async () => {
    const r = await pullBackupFromCloud();
    alert(`Récupération terminée : ${r.sessionCount} séance(s) et ${r.libraryCount} exercice(s) de bibliothèque mis à jour.`);
  }));
  on("sync-forget-btn", "click", () => {
    if (!confirm("Oublier ce code de synchronisation sur cet appareil ? Tes données locales ne sont pas touchées, mais cet appareil ne se synchronisera plus tant que tu n'auras pas remis un code.")) return;
    forgetSyncCode();
    renderSyncSection();
  });
  // Ferme n'importe quelle fenêtre (gif, ajout d'exercice...) si on touche
  // à côté, en dehors de son contenu.
  document.querySelectorAll(".modal-backdrop").forEach((backdrop) => {
    backdrop.addEventListener("click", (e) => {
      if (e.target === backdrop) backdrop.classList.remove("open");
    });
  });

  await renderJournal();
  goTo("journal");
}

document.addEventListener("DOMContentLoaded", init);
