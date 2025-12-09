from pydantic import BaseModel, EmailStr
from typing import Optional

class PatientCreate(BaseModel):
    name: str
    email: str
    password: str
    phone: Optional[str] = None
    language: Optional[str] = "English"

class PatientOut(BaseModel):
    id: int
    name: str
    email: str
    phone: Optional[str]
    language: Optional[str]

    class Config:
        from_attributes = True

class WaitMateCreate(BaseModel):
    patient_id: int
    reason: Optional[str] = None
    duration: Optional[str] = None
    severity: Optional[str] = None
    attempted_remedies: Optional[str] = None
    eaten_food: Optional[str] = None
    chronic_medication: Optional[str] = None
    feeling_now: Optional[str] = None
    flagged: Optional[int] = 0

class WaitMateOut(BaseModel):
    id: int
    patient_id: int
    reason: Optional[str]
    duration: Optional[str]
    severity: Optional[str]
    symptoms: Optional[str] = None
    created_at: Optional[str]
    class Config:
        orm_mode = True

class UserCreate(BaseModel):
    name: str
    email: EmailStr
    password: str
    location: str
    gender: str

class UserOut(BaseModel):
    id: int
    name: str
    email: EmailStr
    location: str
    gender: str

    class Config:
        from_attributes = True

class RegisterUser(BaseModel):
    name: str
    email: str
    password: str
    location: str
    gender: str
    profile: str
