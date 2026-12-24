import json
import os

from groq import Groq

from rag.pipeline import run_analysis_pipeline, run_chat_pipeline
from rag.prompt_builder import build_chat_prompt


def _get_groq_client():
    api_key = os.getenv("GROQ_API_KEY")
    if not api_key:
        raise RuntimeError("GROQ_API_KEY is not configured.")
    return Groq(api_key=api_key)


def analyze_with_rag(data):
    try:
        result = run_analysis_pipeline(data)
        return {"success": True, "analysis": result}
    except Exception as e:
        return {"success": False, "error": str(e)}


def chat_with_rag(context, question):
    try:
        client = _get_groq_client()
        enriched_context = run_chat_pipeline(context, question)
        prompt = build_chat_prompt(enriched_context, question)

        response = client.chat.completions.create(
            model="openai/gpt-oss-20b",
            messages=[{"role": "user", "content": prompt}],
            temperature=0.1,
            response_format={"type": "json_object"},
        )

        raw = response.choices[0].message.content
        try:
            parsed = json.loads(raw)
            return {"success": True, "answer": parsed.get("answer", raw)}
        except Exception:
            return {"success": True, "answer": raw}

    except Exception as e:
        return {"success": False, "error": str(e)}