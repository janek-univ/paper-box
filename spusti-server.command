#!/bin/bash
# Spustí lokálny server s hrou Paper Box a vypíše adresu pre Mi Box.
cd "$(dirname "$0")" || exit 1
PORT=8080
IP=$(ipconfig getifaddr en0 2>/dev/null || ipconfig getifaddr en1 2>/dev/null || echo "IP-počítača")
echo "======================================================"
echo "  Paper Box beží!"
echo "  Na Mi Boxe (TV Bro) otvor:  http://$IP:$PORT"
echo ""
echo "  Ovládanie: šípky = smer, OK = štart/pauza,"
echo "             P/Esc = pauza, R = reštart kola, M = zvuk"
echo "  Ukončíš klávesmi Ctrl+C."
echo "======================================================"
python3 -m http.server "$PORT"
