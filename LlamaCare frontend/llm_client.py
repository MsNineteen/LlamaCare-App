# llm_client.py - simple LLM adapter with mock behavior if no key provided
import os
import json
import requests
from dotenv import load_dotenv

load_dotenv()

LLAMA_API_KEY = os.getenv("LLAMA_API_KEY", "")
LLAMA_API_URL = os.getenv("LLAMA_API_URL", "")

def llama_call(prompt: str, max_tokens: int = 256, temperature: float = 0.0):
    if not LLAMA_API_KEY or not LLAMA_API_URL:
        # Mock response for testing/demo
        return { "text": f"MOCK: {prompt[:200]}" }
    headers = {
        "Authorization": f"Bearer {LLAMA_API_KEY}",
        "Content-Type": "application/json"
    }
    payload = {
        "model": "llama-3.2-11b",
        "prompt": prompt,
        "max_tokens": max_tokens,
        "temperature": temperature
    }
    try:
        r = requests.post(LLAMA_API_URL, json=payload, headers=headers, timeout=30)
        r.raise_for_status()
        return r.json()
    except Exception as e:
        return {"text": f"LLM_ERROR: {str(e)}"}
