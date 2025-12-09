# LlamaCare Backend (FastAPI + SQLite)
Quick-start instructions:
1. Create and activate a Python venv:
   - python -m venv venv
   - venv\Scripts\activate  (Windows) or source venv/bin/activate (Mac/Linux)
2. Install dependencies:
   - pip install -r requirements.txt
3. (Optional) Create a .env file with:
   LLAMA_API_KEY=
   LLAMA_API_URL=
4. Create database & seed sample data:
   - python seed.py
5. Run the server:
   - uvicorn main:app --reload
6. Open Swagger UI: http://127.0.0.1:8000/docs
