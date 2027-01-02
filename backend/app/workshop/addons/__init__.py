"""Tillägg: optional features beside the rest of the workshop.

Every add-on is off until the company turns it on (switches.py), has its own
tables (models.py, all named addon_*) and its own addresses under
/workshop/addons. They read the work orders, the stock and the invoice bases
through the existing services and change those only through them: with every
add-on off, and for whoever does not use them, the app works as before.
"""
