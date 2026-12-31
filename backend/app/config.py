from pydantic_settings import BaseSettings
from typing import List


class Settings(BaseSettings):
    # App
    APP_NAME: str = "Printex Engineers"
    APP_ENV: str = "development"
    DEBUG: bool = True
    SECRET_KEY: str = "change-me"
    ALLOWED_ORIGINS: str = "http://localhost:3000"
    # Whether /public/parts sends selling prices to the separate Sales website.
    # Off by default: the website lists parts and descriptions only.
    PUBLIC_SHOW_PRICES: bool = False

    # Where a new website order is emailed (needs RESEND_API_KEY too). Empty = no
    # email; the order is still saved and shows up for staff.
    ORDER_NOTIFY_EMAIL: str = ""

    # Database
    DATABASE_URL: str
    DATABASE_URL_SYNC: str

    # Redis
    REDIS_URL: str = "redis://localhost:6379/0"

    # JWT
    JWT_SECRET: str = "change-me-jwt-secret"
    JWT_ALGORITHM: str = "HS256"
    ACCESS_TOKEN_EXPIRE_MINUTES: int = 60
    REFRESH_TOKEN_EXPIRE_DAYS: int = 30

    # Google Sign-In
    GOOGLE_CLIENT_ID: str = ""

    # Africa's Talking
    AT_USERNAME: str = "sandbox"
    AT_API_KEY: str = ""
    AT_SENDER_ID: str = "PRINTEX"

    # Gmail: orders and receipts are sent from this mailbox (for example printexengineers@gmail.com).
    # Option 1 (works on any host): the Gmail API over https. Needs the three GMAIL_ values below.
    # Option 2: a Gmail App Password over SMTP (some free hosts block SMTP, then use option 1).
    GMAIL_USER: str = ""
    GMAIL_CLIENT_ID: str = ""
    GMAIL_CLIENT_SECRET: str = ""
    GMAIL_REFRESH_TOKEN: str = ""
    GMAIL_APP_PASSWORD: str = ""
    # Option 0 (easiest): the Printex website sends the email through Gmail for us (see /api/mail-relay).
    MAIL_RELAY_URL: str = ""
    MAIL_RELAY_SECRET: str = ""
    # The address of this server as customers can reach it: used for the receipt link sent on WhatsApp.
    PUBLIC_API_URL: str = "https://printex-new-inventory-system.onrender.com"

    # Resend
    RESEND_API_KEY: str = ""
    EMAIL_FROM: str = "noreply@printexengineers.co.ke"

    # M-Pesa Daraja
    MPESA_CONSUMER_KEY: str = ""
    MPESA_CONSUMER_SECRET: str = ""
    MPESA_SHORTCODE: str = "174379"
    MPESA_PASSKEY: str = ""
    MPESA_CALLBACK_URL: str = "https://example.com/api/v1/payments/mpesa/callback"
    MPESA_ENV: str = "sandbox"

    # Flutterwave
    FLW_PUBLIC_KEY: str = ""
    FLW_SECRET_KEY: str = ""
    FLW_WEBHOOK_SECRET: str = ""

    # Cloudflare R2
    R2_ACCOUNT_ID: str = ""
    R2_ACCESS_KEY_ID: str = ""
    R2_SECRET_ACCESS_KEY: str = ""
    R2_BUCKET_NAME: str = "printex-media"
    R2_PUBLIC_URL: str = ""

    @property
    def allowed_origins_list(self) -> List[str]:
        return [o.strip() for o in self.ALLOWED_ORIGINS.split(",")]

    class Config:
        env_file = ".env"
        extra = "ignore"


settings = Settings()
