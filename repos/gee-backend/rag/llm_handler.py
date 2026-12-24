import os
from groq import Groq

_client = None


def _get_client():
    global _client
    api_key = os.getenv("GROQ_API_KEY")
    if not api_key:
        raise RuntimeError("GROQ_API_KEY is not configured.")
    if _client is None:
        _client = Groq(api_key=api_key)
    return _client


def generate_response(prompt):
    client = _get_client()
    response = client.chat.completions.create(
        model="openai/gpt-oss-20b",
        messages=[
            {
                "role": "user",
                "content": prompt,
            }
        ],
        temperature=0.1,
    )

    return response.choices[0].message.content