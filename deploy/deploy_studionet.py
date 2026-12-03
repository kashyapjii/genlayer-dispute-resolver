"""Deploy DisputeResolver to GenLayer studionet with the existing deployer key (never printed)."""
import json, sys
from pathlib import Path
from genlayer_py import create_client
from genlayer_py.chains import studionet
from eth_account import Account
KEY = sys.argv[1]  # file holding a throwaway studionet private key
acct = Account.from_key(open(KEY).read().strip())
print("deployer", acct.address)
c = create_client(chain=studionet, account=acct)
code = open(Path(__file__).resolve().parent.parent / "contracts" / "dispute_resolver.py").read()
fees = c.estimate_transaction_fees()
txh = c.deploy_contract(code=code, args=[], fees=fees)
print("tx", txh)
open("deploy_tx.txt","w").write(txh)
r = c.wait_for_transaction_receipt(transaction_hash=txh, interval=5000, retries=40)
s = json.dumps(r, default=str)
open("deploy_receipt.json", "w").write(s)
d = json.loads(s)
print({k: d.get(k) for k in ("status_name", "result_name", "txExecutionResultName", "to_address", "recipient")})
