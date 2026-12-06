"""The WorkPilot AI logo at the top of the server's HTML emails.

The logo travels inside the message as an inline part (``Content-ID``), so a
mail client never fetches a remote image: nothing to track, nothing to block.
Its ``alt`` text keeps the name when a client hides images. The file is fixed
(``server/assets/email-logo.png``, the « Plan de vol » horizontal logo on a
light background); no caller chooses a path.
"""

from __future__ import annotations

from email.message import EmailMessage
from functools import cache
from pathlib import Path

LOGO_FILE = Path(__file__).resolve().parent.parent / "assets" / "email-logo.png"
LOGO_CID = "workpilot-logo@workpilot.ai"

# Displayed at 200 px wide; the file is about six times larger for sharp
# rendering on dense screens, with the same 1236 × 408 proportions.
HEADER_HTML = (
    f'<p style="margin:0 0 16px"><img src="cid:{LOGO_CID}" alt="WorkPilot AI"'
    ' width="200" height="66" style="display:block;border:0;height:auto"></p>'
)


@cache
def _logo_bytes() -> bytes:
    return LOGO_FILE.read_bytes()


def attach_logo(msg: EmailMessage) -> EmailMessage:
    """Put the logo next to the HTML part of ``msg``, which shows it through
    :data:`HEADER_HTML`. The HTML part becomes ``multipart/related``."""
    page = msg.get_body(preferencelist=("html",))
    if page is None:
        raise ValueError("the message has no HTML part")
    page.add_related(
        _logo_bytes(),
        maintype="image",
        subtype="png",
        cid=f"<{LOGO_CID}>",
        disposition="inline",
        filename="workpilot-ai.png",
    )
    return msg
