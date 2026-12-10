"""Answering a question: pick the tools by what the question is about, run
them, and let the language model (if any) explain the facts.

The tools decide the facts; the model only words them. Without a model, or
when it does not answer, the reply is the facts themselves, with a calm
notice, so the user always gets the numbers and the links.
"""

import asyncio
import logging
import re

from sqlalchemy.orm import Session

from app.services.ai_router.router import AIUnavailable, ai_router
from app.services.assistant import briefing as briefing_service
from app.services import assistant_ops
from app.services.assistant import proposals, tools
from app.services.assistant.facts import ToolResult
from app.workshop.dependencies import WorkshopActor

logger = logging.getLogger("faltkoll.assistant")

MODEL_DOWN = (
    "AI-motorn svarar inte just nu. Här är nyckeltalen och länkarna, hämtade direkt ur systemet."
)
RULES_MODE = "Regelbaserat läge: svaret är nyckeltalen och länkarna, utan språkmodell."

SYSTEM_PROMPT = (
    "Du är verksamhetsassistent i Fältkoll, ett system för verkstäder med fälttekniker. "
    "Svara kort och konkret på svenska. Du får ENDAST använda fakta nedan, som är hämtade "
    "och beräknade av systemet. Räkna aldrig om, summera aldrig själv och hitta aldrig på "
    "siffror, ordernummer, artiklar eller tekniska uppgifter. Citera belopp, antal och saldon "
    "exakt som de står. Om svaret saknas i fakta, säg det. Prioritera och föreslå nästa steg. "
    "Nämn ordernummer och artikelnummer så att användaren kan klicka på källorna."
)

TOPICS = {
    "billing": r"fakturer|faktura|ofakturer|belopp|kronor|\bkr\b|ekonomi|intäkt|avvik.*(tim|pris)",
    "stock": r"lager|saldo|negativ|minimi|beställ|inventer|parti|batch|bäst före|utgå|servicebil|\bbil(en)?\b|slut|reservdel",
    "work_orders": r"order|jobb|planer|försen|otilldel|tekniker|belägg|idag|först|prioriter|ta tag",
    "machine_history": r"\bmk[- ]?\d|maskin|kund|historik|tidigare",
    "manuals": r"manual|instruktion|dokument|felkod|hur (gör|byter|monterar|kontrollerar)|moment|åtdragning|specifikation",
}


# Questions about the live state (assistant_ops): deviations against the
# company's balance, machines to replace and the pickup time, the day.
LIVE_STATE = (r"avvik|företagets saldo|\berp\b|byt(a|as)? ut|bytas|utbyte|hämta in|inhämt|kritisk"
              r"|först idag|ta tag i först|dagens läge")

WANTS_COUNT = r"(skapa|gör|lägg upp|förbered|utkast).*(inventer)|kontrollinventer"
WANTS_ORDER = r"(skapa|ny|lägg upp|utkast|förbered).*(arbetsorder|order)"
WANTS_TEXT = r"servicerapport|arbetsbeskrivning|kundvänlig|snygga till|strukturera|skriv om"


def topics_of(question: str) -> list[str]:
    found = [topic for topic, pattern in TOPICS.items() if re.search(pattern, question, re.I)]
    return found or ["work_orders"]


async def ask_model(prompt: str, system_prompt: str, history: list[dict[str, str]] | None = None) -> str | None:
    """The model's answer, or None when there is no model or it fails."""
    try:
        return await ai_router.generate(prompt=prompt, system_prompt=system_prompt, history=history)
    except AIUnavailable:
        return None
    except (Exception, asyncio.CancelledError) as error:  # noqa: BLE001 - any model failure means "no answer"
        logger.warning("Language model did not answer: %s", type(error).__name__)
        return None


async def polish(notes: str) -> tuple[str, bool]:
    """A technician's notes as a customer-friendly work description: by the
    model if it answers, else tidied by rules. Returns (text, by_model)."""
    answer = await ask_model(
        notes,
        "Skriv om teknikerns anteckning till en kort, saklig och kundvänlig arbetsbeskrivning på "
        "svenska för en servicerapport. Använd bara det som står i anteckningen; lägg inte till "
        "åtgärder, delar, mått eller siffror. Svara med enbart texten.",
    )
    if answer and answer.strip():
        return answer.strip(), True
    return proposals.tidy(notes), False


async def build_proposals(db: Session, actor: WorkshopActor, question: str) -> list[dict]:
    """Proposals the question asks for, saved as pending. Nothing else
    changes until the user approves one."""
    found = []
    if re.search(WANTS_COUNT, question, re.I):
        found.append(proposals.stock_count_for_negative(db, actor))
    if re.search(WANTS_TEXT, question, re.I):
        order = proposals.find_order(db, actor, question)
        if order is not None and proposals.may_write_text(actor, order):
            notes = proposals.after_colon(question) or order.work_text or ""
            if notes.strip():
                text, by_model = await polish(notes)
                found.append(proposals.work_text_draft(db, actor, order, text, by_model))
    elif re.search(WANTS_ORDER, question, re.I):
        found.append(proposals.work_order_draft(db, actor, question))
    return [proposal for proposal in found if proposal]


async def run_tools(db: Session, actor: WorkshopActor, question: str) -> tuple[list[ToolResult], list[str]]:
    """The tools the question is about that the caller may use, and a note
    for each the caller may not."""
    results, refused = [], []
    live = bool(re.search(LIVE_STATE, question, re.I))
    if live:
        results += assistant_ops.live_results(db, actor, question)
    for topic in topics_of(question):
        # The live state already has the deviations and the machines.
        if live and topic == "stock":
            continue
        if live and topic == "machine_history" and not tools.find_machines(db, actor.tenant_id, question):
            continue
        if topic == "billing":
            if not tools.sees_finance(actor):
                refused.append(tools.OFFICE_ONLY)
                continue
            results.append(tools.billing(db, actor))
        elif topic == "stock":
            results.append(tools.stock(db, actor))
        elif topic == "work_orders":
            results.append(tools.work_orders(db, actor))
        elif topic == "machine_history":
            results.append(tools.machine_card(db, actor, question))
        elif topic == "manuals":
            results.append(await tools.manuals(db, actor, question))
    # A question about a machine also gets the manuals, so the history and
    # the documentation can be read together.
    if any(r.tool == "machine_history" for r in results) and not any(r.tool == "manuals" for r in results):
        manual = await tools.manuals(db, actor, question)
        if manual.sources:
            results.append(manual)
    return results, refused


def _sources(results: list[ToolResult], role: str) -> list[dict]:
    seen, sources = set(), []
    for result in results:
        for source in result.sources:
            if (source.kind, source.id) not in seen:
                seen.add((source.kind, source.id))
                sources.append(source.as_dict(role))
    return sources


async def answer(db: Session, actor: WorkshopActor, question: str,
                 history: list[dict[str, str]] | None = None) -> dict:
    results, refused = await run_tools(db, actor, question)
    found_proposals = await build_proposals(db, actor, question)
    facts_text = "\n\n".join(result.as_text() for result in results) or "Inga fakta hittades."
    prompt_facts = facts_text
    if refused:
        prompt_facts += "\n\nEj tillgängligt för användarens roll: " + " ".join(sorted(set(refused)))

    mode, notice = "ai", None
    text = None
    if ai_router.provider == "none":
        mode, notice = "rules", RULES_MODE
    else:
        text = await ask_model(
            f"Fråga: {question}\n\nFAKTA FRÅN SYSTEMET:\n{prompt_facts}",
            SYSTEM_PROMPT,
            history=history,
        )
        if text is None:
            mode, notice = "fallback", MODEL_DOWN
    if text is None:
        text = facts_text

    return {
        "answer": text,
        "mode": mode,
        "notice": notice,
        "refused": sorted(set(refused)),
        "facts": [result.as_dict(actor.role) for result in results],
        "sources": _sources(results, actor.role),
        "proposals": found_proposals,
        "model": ai_router.model if mode == "ai" else None,
    }


async def briefing_summary(db: Session, actor: WorkshopActor) -> dict:
    """A short recommendation for the day on top of the briefing, if a
    model answers; else none (the panel works without it)."""
    result = briefing_service.briefing(db, actor)
    text = None
    if ai_router.provider != "none":
        text = await ask_model(
            "Dagens punkter:\n" + briefing_service.as_text(result),
            SYSTEM_PROMPT + " Ge en dagsrekommendation i högst tre meningar: vad först och varför.",
        )
    return {"summary": text, "model": ai_router.model if text else None}
