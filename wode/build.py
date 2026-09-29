import argparse
import csv
import json
import os
from pathlib import Path
import shutil
import subprocess
import winreg


ROOT = Path(__file__).resolve().parents[1]
SETUP = ROOT / '.build/win32-x64/user-setup'


def require_closed():
	result = subprocess.run(
		['tasklist.exe', '/FI', 'IMAGENAME eq Wode.exe', '/FO', 'CSV', '/NH'],
		check=True, capture_output=True, text=True,
	)
	if any(row and row[0].casefold() == 'wode.exe' for row in csv.reader(result.stdout.splitlines())):
		raise SystemExit('Save your work and close Wode, then retry. No processes were stopped.')


def build():
	node = shutil.which('node.exe')
	if not node or not (ROOT / 'node_modules/gulp/bin/gulp.js').is_file():
		raise SystemExit('Install Node and run npm ci in the vscode checkout first.')
	signtool = shutil.which('signtool.exe')
	if not signtool:
		sdk = Path(os.environ['ProgramFiles(x86)']) / 'Windows Kits/10/bin'
		signtool = max(sdk.glob('10.*/x64/signtool.exe'), default=None,
			key=lambda p: tuple(map(int, p.parent.parent.name.split('.'))))
	if not signtool:
		raise SystemExit('Install the Windows SDK (signtool.exe is required).')
	env = os.environ.copy()
	env['PATH'] = str(Path(signtool).parent) + os.pathsep + env.get('PATH', '')
	env['npm_config_msvs_version'] = '2022'
	env['npm_package_config_node_gyp_msvs_version'] = '2022'
	env['VSCODE_QUALITY'] = 'stable'
	env['BUILD_SOURCEVERSION'] = subprocess.check_output(
		['git', '-C', str(ROOT), 'rev-parse', 'HEAD'], text=True,
	).strip()
	(ROOT / '.build').mkdir(exist_ok=True)
	manifest = ROOT / 'extensions/copilot/package.json'
	original_manifest = manifest.read_bytes()
	try:
		# The full task rebuilds extensions too; -min-ci would reuse stale extension output.
		for task in ('vscode-win32-x64-min', 'vscode-win32-x64-inno-updater', 'vscode-win32-x64-user-setup'):
			log = ROOT / '.build' / f'wode-{task}.log'
			print(f'Building {task}; log: {log}', flush=True)
			with log.open('w', encoding='utf-8') as output:
				result = subprocess.run(
					[node, '--experimental-strip-types', '--max-old-space-size=8192',
						'node_modules/gulp/bin/gulp.js', task],
					cwd=ROOT, env=env, stdin=subprocess.DEVNULL, stdout=output, stderr=subprocess.STDOUT,
				)
			if result.returncode:
				raise SystemExit(f'{task} failed ({result.returncode}); see {log}')
	finally:
		# Copilot's build rewrites the source manifest in place.
		# Restore after build to avoid dirtying the source checkout.
		manifest.write_bytes(original_manifest)
	print(f'Installer ready: {SETUP / "VSCodeSetup.exe"}', flush=True)


def install():
	installer = SETUP / 'VSCodeSetup.exe'
	if not installer.is_file():
		raise SystemExit('No installer found; run without --install-only to build it first.')
	product = json.loads((SETUP / 'product.json').read_text(encoding='utf-8'))
	if (product.get('target'), product.get('win32x64UserAppId')) != (
		'user', '{{59141455-9D9D-405F-8EB7-9E78B12414B4}',
	):
		raise SystemExit('Refusing to install anything other than the Wode user build.')
	require_closed()
	destination = Path(os.environ['LOCALAPPDATA']) / 'Programs/Wode'
	log = ROOT / '.build/wode-install.log'
	print(f'Installing Wode; log: {log}', flush=True)
	subprocess.run([
		str(installer), '/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART', '/SP-',
		'/NOCLOSEAPPLICATIONS', '/NORESTARTAPPLICATIONS',
		'/MERGETASKS=addcontextmenufiles,addcontextmenufolders,!runcode',
		f'/DIR={destination}', f'/LOG={log}',
	], check=True)
	menu_icon = destination / 'resources/app/resources/win32/wode-context-menu.ico'
	for context, argument in (('*', '%1'), ('Directory', '%V'), ('Directory\\Background', '%V'), ('Drive', '%V')):
		key_path = rf'Software\Classes\{context}\shell\wode'
		with winreg.OpenKey(winreg.HKEY_CURRENT_USER, key_path) as key:
			icon = Path(winreg.QueryValueEx(key, 'Icon')[0])
		if icon != menu_icon or not icon.is_file():
			raise SystemExit(f'Unexpected context-menu icon at HKCU\\{key_path}: {icon}')
		with winreg.OpenKey(winreg.HKEY_CURRENT_USER, key_path + r'\command') as key:
			command = winreg.QueryValueEx(key, '')[0]
		if command != f'"{destination / "Wode.exe"}" "{argument}"':
			raise SystemExit(f'Unexpected context-menu command at HKCU\\{key_path}: {command}')
	print('Installed Wode; Open with Wode registered for files, folders, backgrounds, and drives.')
	print('Wode left closed. On Windows 11, use Show more options.')


def main():
	parser = argparse.ArgumentParser()
	mode = parser.add_mutually_exclusive_group()
	mode.add_argument('--build-only', action='store_true', help='build the package and installer without installing')
	mode.add_argument('--install-only', action='store_true', help='install the existing installer without rebuilding')
	args = parser.parse_args()
	product = json.loads((ROOT / 'product.json').read_text(encoding='utf-8'))
	if product.get('applicationName') != 'wode':
		raise SystemExit('Run this script from a Wode checkout.')
	if not args.install_only:
		if not args.build_only:
			require_closed()
		build()
	if not args.build_only:
		install()


if __name__ == '__main__':
	main()
