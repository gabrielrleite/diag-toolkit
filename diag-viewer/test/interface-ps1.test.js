'use strict';
// node diag-viewer/test/interface-ps1.test.js — textos e cores da janela WPF de instaladores .ps1 (interface-ps1.js)
const assert = require('assert');
const { analisar, aplicar } = require('../interface-ps1.js');
const ps1 = `﻿# instalador
function Get-Theme {
    if ($light) {
        $theme = @{
            Base = '#F3F3F3'; Card = '#FBFBFB'; Text = '#1B1B1B'; Text2 = '#5C5C5C'; Overlay = '#4D000000'
            Accent = $(if ($accent) { $accent } else { '#005FB8' }); OnAccent = '#FFFFFF'
        }
    } else {
        $theme = @{
            Base = '#202020'; Card = '#2B2B2B'; Text = '#FFFFFF'; Text2 = '#CFCFCF'; Overlay = '#99000000'
            Accent = $(if ($accent) { $accent } else { '#4CC2FF' }); OnAccent = '#000000'
        }
    }
    $theme
}
$xamlText = @'
<Window Title="Instalador" Background="@Base@">
  <StackPanel><TextBlock Text="Instalar"/><TextBlock Text="&#xE73E;"/><Button Content="P &amp; D"/><TextBlock Text="{Binding Tag}"/></StackPanel>
</Window>
'@
$x = 1`;
const a = analisar(ps1);
assert.deepStrictEqual(a.textos, ['Instalador', 'Instalar', 'P &amp; D']); // sem ícones nem bindings
assert.strictEqual(a.temas.claro.Accent, '#005FB8');
assert.strictEqual(a.temas.escuro.Base, '#202020');
assert.strictEqual(a.temas.claro.Overlay, '#4D000000');
assert.ok(a.destaqueWindows);
const n = aplicar(ps1, { textos: { Instalar: 'Instalar <agora>', 'P &amp; D': 'P & D 2' }, cores: { claro: { Base: '#EEEEEE', Accent: '#0A7A3B' }, escuro: { Text: '#FAFAFA' } }, destaqueFixo: true });
assert.ok(n.startsWith('﻿'));
assert.ok(n.includes('Text="Instalar &lt;agora&gt;"') && n.includes('Content="P &amp; D 2"'));
assert.ok(n.includes("Base = '#EEEEEE'") && n.includes("Base = '#202020'") && n.includes("Text = '#FAFAFA'"));
// fixo: os dois temas deixam de usar a cor de destaque do Windows (cada um com a sua cor)
assert.ok(n.includes("Accent = '#0A7A3B'") && n.includes("Accent = '#4CC2FF'") && !n.includes('$(if ($accent)'));
// sem fixar: só troca a cor padrão (quando o Windows não tem cor de destaque)
assert.ok(aplicar(ps1, { cores: { claro: { Accent: '#0A7A3B' } } }).includes("else { '#0A7A3B' }"));
assert.strictEqual(aplicar(ps1, null), ps1);
assert.strictEqual(analisar('sem janela'), null);
console.log('interface-ps1: ok');
