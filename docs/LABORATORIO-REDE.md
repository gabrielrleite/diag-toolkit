# Laboratório da varredura de rede (Sophos + servidor + dispositivos simulados)

Para estudar, sem mexer na rede de produção, o que a Central consegue descobrir **de outra VLAN**: MAC, tipo de equipamento e o que o firewall Sophos deixa passar (SNMP, NetBIOS, ONVIF, UPnP) e se o Sophos entrega a tabela ARP por SNMP.

Roda num PC com Windows usando o **VirtualBox** (gratuito). No **Hyper-V** é igual, trocando "Rede interna" por "Switch virtual interno".

## Topologia

```
                 Rede interna "lab-lan0" (192.168.0.0/24)          Rede interna "lab-lan13" (192.168.13.0/24)
 ┌──────────────────────┐        │                                         │        ┌─────────────────────────────┐
 │ VM servidor (Ubuntu) │────────┤                                         ├────────│ VM dispositivos (Ubuntu)    │
 │ 192.168.0.2          │        │    ┌──────────────────────────────┐     │        │ 192.168.13.8/.50/.106/.223… │
 │ Docker + stack       │        └────│ VM Sophos Firewall           │─────┘        │ simulador-dispositivos.js   │
 │ (Central, arp-host)  │             │ port1 192.168.0.254 (LAN)    │              └─────────────────────────────┘
 └──────────────────────┘             │ port2 192.168.13.254 (LAN)   │
                                      │ port3 NAT do VirtualBox (WAN)│ ── internet (registro/licença do Sophos)
                                      └──────────────────────────────┘
```

Opcional: uma VM Windows na `lab-lan13` para testar o NetBIOS de um Windows de verdade (e o firewall do Windows).

## Recursos sugeridos

| VM | vCPU | RAM | Disco | Placas de rede |
|---|---|---|---|---|
| Sophos Firewall | 2 | 4 GB | 40 GB | 3: `lab-lan0`, `lab-lan13`, NAT |
| Servidor (Ubuntu Server 24.04) | 2 | 2 GB | 20 GB | 1: `lab-lan0` |
| Dispositivos (Ubuntu Server 24.04) | 1 | 1 GB | 10 GB | 1: `lab-lan13` |

Total ≈ 7 GB de RAM: o PC precisa de 12 GB ou mais.

## 0. Hyper-V (Windows 10/11 Pro): script pronto

`laboratorio/criar-lab-hyperv.ps1` (PowerShell como administrador) liga o Hyper-V se precisar (pede reinício), cria os switches **privados** `lab-lan0` e `lab-lan13` (a rede do PC não é tocada) e as três VMs com CPU limitada (teto de 50% por núcleo virtual) e memória fixa, desligadas e sem janela, para o PC continuar livre:

```powershell
powershell -ExecutionPolicy Bypass -File .\laboratorio\criar-lab-hyperv.ps1 -SophosIso C:\Laboratorio\sophos.iso -UbuntuIso C:\Laboratorio\ubuntu-24.04-live-server-amd64.iso
powershell -ExecutionPolicy Bypass -File .\laboratorio\criar-lab-hyperv.ps1 -Ligar      # liga as VMs (sem janela)
vmconnect localhost lab-sophos                                                          # console, quando precisar
powershell -ExecutionPolicy Bypass -File .\laboratorio\criar-lab-hyperv.ps1 -Remover    # apaga tudo do laboratório
```

No Hyper-V, a "port3/NAT" do Sophos é o **Default Switch** (internet pelo NAT do Windows). Antes: **SVM Mode** ligado no BIOS.

## 1. Sophos Firewall

1. Baixe a imagem do **Sophos Firewall** (software appliance, ISO) no site da Sophos. Para laboratório há a **avaliação gratuita de 30 dias**; a *Home Edition* é gratuita, mas só para uso pessoal. Confira na página de download quais formatos estão disponíveis para VirtualBox/Hyper-V.
2. Crie a VM com as 3 placas na ordem da tabela (port1 = `lab-lan0`, port2 = `lab-lan13`, port3 = NAT) e instale a partir da ISO.
3. No console, ajuste o IP da port1 para **192.168.0.254/24**. Pelo navegador de uma VM na `lab-lan0` (ou do servidor, com túnel), abra `https://192.168.0.254:4444`, conclua o assistente e registre a avaliação (usa a port3/NAT para a internet).
4. **Rede › Interfaces:** port2 = **192.168.13.254/24**, zona **LAN**.
5. **Regras e políticas › Firewall:** regra LAN → LAN permitindo tudo entre 192.168.0.0/24 e 192.168.13.0/24 (como deve ser em produção; depois teste restringindo para ver o que a varredura perde).
6. **SNMP (para o teste dos MACs):**
   - *Administração › SNMP*: ligar o agente; comunidade v2c `laboratorio`, IP **192.168.0.2**, só consulta.
   - *Administração › Device access*: marcar **SNMP** na zona **LAN**.

## 2. VM servidor (Central)

```bash
sudo apt-get update && sudo apt-get install -y docker.io docker-compose-v2 git
sudo ip addr  # confira a placa; configure 192.168.0.2/24, gateway 192.168.0.254 no netplan
git clone https://github.com/gabrielrleite/diag-toolkit.git && cd diag-toolkit
# variáveis da stack (as mesmas do Portainer); REDE_FAIXAS_EXTRA não é necessário: 192.168.x já é interna
export UPLOAD_TOKEN=lab-envio READ_TOKEN=lab-leitura
sudo -E docker compose -f portainer-stack.yml up -d diag-viewer arp-host permissoes
```

Abra `http://192.168.0.2` (de uma VM na `lab-lan0`, ou encaminhe a porta no VirtualBox) › **Manutenção de TI › Varredura de rede**.

## 3. VM dispositivos (simulador)

```bash
sudo apt-get update && sudo apt-get install -y nodejs git
git clone https://github.com/gabrielrleite/diag-toolkit.git && cd diag-toolkit
# um IP para cada dispositivo do laboratorio/dispositivos.json (troque eth0 pelo nome da placa)
for ip in 8 50 106 223 243; do sudo ip addr add 192.168.13.$ip/24 dev eth0; done
sudo ip route add default via 192.168.13.254
sudo node laboratorio/simulador-dispositivos.js laboratorio/dispositivos.json
```

O simulador responde como cada equipamento responderia (edite `laboratorio/dispositivos.json` para mudar):

| IP | Tipo | Consulta da Central | Resultado esperado |
|---|---|---|---|
| .223, .243 | câmera / gravador Intelbras | ONVIF (UDP 3702), identificador sem MAC, como as reais | câmera/gravador, modelo, **sem MAC** |
| .50 | PC Windows | NetBIOS (UDP 137) | MAC + nome do PC |
| .106 | impressora | SNMP (UDP 161, `public`) | MAC pelo SNMP |
| .8 | aparelho UPnP | SSDP (UDP 1900), USN terminando no MAC | MAC provável |

## 4. Experimentos

1. **Linha de base:** varra `192.168.13.0/24` com portas. Confira a tabela e o *Diagnóstico* contra a tabela acima.
2. **MAC pelo Sophos:** em *Ler MACs do gateway* use `192.168.13.254` (ou `192.168.0.254`) com a comunidade `laboratorio` e clique em **Testar**. Responde? Quantos MACs? Se responder mas a tabela vier vazia, o Sophos não expõe a ARP por SNMP — anote a versão do SFOS.
3. **O que o firewall bloqueia:** troque a regra LAN → LAN por uma que libere só TCP 80/443 e repita a varredura: o que some (NetBIOS? ONVIF? SNMP?) mostra o que precisa estar liberado em produção para a Central.
4. **NetBIOS de um Windows real (opcional):** com a VM Windows na `lab-lan13`, varra e veja se ela responde; depois ative o firewall do Windows no perfil *Público* e repita.
5. **Câmera real (se puder trazer uma para a bancada):** ligue-a na `lab-lan13` (placa em modo bridge com uma porta física) e repita — é o único jeito de confirmar a busca de dispositivos Intelbras (UDP 37810) e o ONVIF com login.

Anote o resultado de cada experimento (prints do *Diagnóstico* e a planilha CSV): é o que decide o que vale a pena implementar.
