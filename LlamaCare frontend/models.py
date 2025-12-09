from sqlalchemy import Column, Integer, String, Text, DateTime, ForeignKey
from database import Base
import datetime

def now_iso():
    return datetime.datetime.utcnow().isoformat()

class Patient(Base):
    __tablename__ = "patients"
    id = Column(Integer, primary_key=True, index=True)
    name = Column(String, index=True)
    email = Column(String, unique=True, nullable=False)
    password = Column(String, nullable=False)
    phone = Column(String, nullable=True)
    language = Column(String, default="English")
    date_created = Column(String, default=now_iso)

class WaitMateRecord(Base):
    __tablename__ = "waitmate_records"
    id = Column(Integer, primary_key=True, index=True)
    patient_id = Column(Integer, ForeignKey("patients.id"), index=True)
    reason = Column(Text, nullable=True)
    duration = Column(String, nullable=True)
    severity = Column(String, nullable=True)  # low / medium / high
    attempted_remedies = Column(Text, nullable=True)
    eaten_food = Column(Text, nullable=True)
    chronic_medication = Column(Text, nullable=True)
    feeling_now = Column(Text, nullable=True)
    flagged = Column(Integer, default=0)
    created_at = Column(String, default=now_iso)

class DoctorSummary(Base):
    __tablename__ = "doctor_summaries"
    id = Column(Integer, primary_key=True, index=True)
    patient_id = Column(Integer, ForeignKey("patients.id"), index=True)
    waitmate_id = Column(Integer, ForeignKey("waitmate_records.id"))
    summary_text = Column(Text, nullable=True)
    severity = Column(String, nullable=True)
    suggested_risks = Column(Text, nullable=True)
    created_at = Column(String, default=now_iso)

class SurgeryBooking(Base):
    __tablename__ = "surgery_bookings"
    id = Column(Integer, primary_key=True, index=True)
    patient_id = Column(Integer, ForeignKey("patients.id"), index=True)
    procedure_name = Column(String, nullable=True)
    surgery_iso = Column(String, nullable=True)
    doctor_name = Column(String, nullable=True)
    status = Column(String, default="pending")
    created_at = Column(String, default=now_iso)

class User(Base):
    __tablename__ = "users"

    id = Column(Integer, primary_key=True, index=True)
    name = Column(String, nullable=False)
    email = Column(String, unique=True, index=True, nullable=False)
    password = Column(String, nullable=False)
    location = Column(String, nullable=False)
    gender = Column(String, nullable=False)
