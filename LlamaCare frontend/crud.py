from sqlalchemy.orm import Session
import models, schemas
from fastapi import HTTPException, status

def create_user(db: Session, user: schemas.UserCreate):
    existing = db.query(models.User).filter(models.User.email == user.email).first()
    if existing:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Email already registered"
        )

    new_user = models.User(
        name=user.name,
        email=user.email,
        password=user.password,
        location=user.location,
        gender=user.gender
    )

    db.add(new_user)
    db.commit()
    db.refresh(new_user)
    return new_user

def authenticate_user(db: Session, email: str, password: str):
    return db.query(models.User).filter(
        models.User.email == email,
        models.User.password == password
    ).first()
