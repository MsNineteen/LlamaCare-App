# seed.py - create tables and add sample data
from database import engine, Base, SessionLocal
import models
from crud import create_patient, create_waitmate
from schemas import PatientCreate, WaitMateCreate

Base.metadata.create_all(bind=engine)
db = SessionLocal()

# create sample patient
p = create_patient(db, PatientCreate(name="Thabo", email="thabo@example.com", password="pass123", phone="+27123456789", language="isiZulu"))

# create sample waitmate record
wm = WaitMateCreate(
    patient_id=p.id,
    reason="Stomach pain and nausea",
    duration="2 days",
    severity="high",
    attempted_remedies="rest and fluids",
    eaten_food="yes - porridge",
    chronic_medication="none",
    feeling_now="dizzy",
    flagged=0
)
create_waitmate(db, wm)

print("Seed complete. Patient id:", p.id)
db.close()
