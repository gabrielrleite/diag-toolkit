#Requires -Version 5.1
<#
    Migrar-Perfil.ps1  -  Assistente para copiar os dados de um perfil (conta de domínio,
    ou só a pasta que sobrou em C:\Users) para uma conta LOCAL do Windows 10.

    - Cria a conta local (opcional) e já gera o perfil dela, sem precisar fazer logon antes.
    - Copia com robocopy /COPY:DAT: as permissões antigas NÃO vêm junto; os arquivos
      herdam as permissões do perfil novo.
    - Nada é apagado da origem. Logs em C:\MigracaoPerfil\
#>

# ======================================================================= Elevação
$principal = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    Start-Process powershell.exe -Verb RunAs -WindowStyle Hidden -ArgumentList "-NoProfile -ExecutionPolicy Bypass -STA -File `"$PSCommandPath`""
    exit
}

Add-Type -AssemblyName PresentationFramework, PresentationCore, WindowsBase

if (-not ('MigNative' -as [type])) {
    Add-Type -TypeDefinition @"
using System;
using System.Text;
using System.Runtime.InteropServices;
public static class MigNative {
    [DllImport("userenv.dll", CharSet = CharSet.Unicode)]
    public static extern int CreateProfile(string pszUserSid, string pszUserName, StringBuilder pszProfilePath, uint cchProfilePath);
    [DllImport("kernel32.dll")]
    public static extern IntPtr GetConsoleWindow();
    [DllImport("user32.dll")]
    public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
}
"@
}

# ======================================================================= Configuração
$UsersRoot   = Split-Path $env:PUBLIC -Parent            # normalmente C:\Users
$LogDir      = Join-Path $env:SystemDrive 'MigracaoPerfil'
$IgnorarPerf = @('Public', 'Default', 'Default User', 'All Users', 'defaultuser0', 'WDAGUtilityAccount')
$PastasStd   = @('Desktop', 'Documents', 'Downloads', 'Pictures', 'Videos', 'Music', 'Favorites', 'Contacts', 'Links')
$IdsNav      = @('Chrome', 'Edge', 'Firefox', 'PST')
$NaoOutras   = $PastasStd + @('AppData', 'Searches', '3D Objects')

$Itens = @(
    @{ Id = 'Desktop';   Texto = 'Área de Trabalho';                         Marcado = $true  }
    @{ Id = 'Documents'; Texto = 'Documentos';                               Marcado = $true  }
    @{ Id = 'Downloads'; Texto = 'Downloads';                                Marcado = $true  }
    @{ Id = 'Pictures';  Texto = 'Imagens';                                  Marcado = $true  }
    @{ Id = 'Videos';    Texto = 'Vídeos';                                   Marcado = $true  }
    @{ Id = 'Music';     Texto = 'Músicas';                                  Marcado = $true  }
    @{ Id = 'Favorites'; Texto = 'Favoritos (IE)';                           Marcado = $true  }
    @{ Id = 'Contacts';  Texto = 'Contatos';                                 Marcado = $false }
    @{ Id = 'Links';     Texto = 'Links';                                    Marcado = $false }
    @{ Id = 'Chrome';    Texto = 'Favoritos do Chrome';                      Marcado = $true  }
    @{ Id = 'Edge';      Texto = 'Favoritos do Edge';                        Marcado = $true  }
    @{ Id = 'Firefox';   Texto = 'Firefox (perfil completo, com senhas)';    Marcado = $true  }
    @{ Id = 'PST';       Texto = 'Arquivos .pst do Outlook';                 Marcado = $true  }
    @{ Id = 'Raiz';      Texto = 'Arquivos soltos na raiz do perfil  (vão para Documentos\Raiz do perfil antigo)'; Marcado = $true }
    @{ Id = 'Outras';    Texto = 'Outras pastas da raiz do perfil  (exceto OneDrive e AppData)';                   Marcado = $true }
)

$Titulos = @{
    1 = @('Escolha o perfil de origem', 'Selecione a pasta de usuário que tem os arquivos. Funciona mesmo se sobrou só a pasta.')
    2 = @('Conta local de destino',     'Crie uma conta local nova ou use uma que já existe neste computador.')
    3 = @('O que copiar',               'As permissões antigas não são copiadas: os arquivos passam a pertencer ao perfil novo.')
    4 = @('Revisar e migrar',           'Confira os dados abaixo. Nada é apagado da pasta de origem.')
}

$script:LogFile   = $null
$script:RoboLog   = $null
$script:Erros     = 0
$script:Perfis    = @()
$script:Checks    = @()
$script:Passo     = 1
$script:Rodando   = $false
$script:Concluido = $false

# ======================================================================= Interface (XAML)
[xml]$xaml = @'
<Window xmlns="http://schemas.microsoft.com/winfx/2006/xaml/presentation"
        xmlns:x="http://schemas.microsoft.com/winfx/2006/xaml"
        Title="Migrar Perfil" Width="940" Height="640" WindowStartupLocation="CenterScreen"
        WindowStyle="None" AllowsTransparency="True" Background="Transparent" ResizeMode="CanMinimize"
        FontFamily="Segoe UI" FontSize="13" Foreground="#1F1F1F" UseLayoutRounding="True">
  <Window.Resources>
    <SolidColorBrush x:Key="Accent" Color="#0F6CBD"/>
    <SolidColorBrush x:Key="AccentDark" Color="#0A3F73"/>
    <SolidColorBrush x:Key="AccentSoft" Color="#EBF3FC"/>
    <SolidColorBrush x:Key="Muted" Color="#616161"/>
    <SolidColorBrush x:Key="Line" Color="#E0E0E0"/>

    <Style x:Key="Card" TargetType="Border">
      <Setter Property="Background" Value="White"/>
      <Setter Property="CornerRadius" Value="8"/>
      <Setter Property="BorderBrush" Value="{StaticResource Line}"/>
      <Setter Property="BorderThickness" Value="1"/>
      <Setter Property="Padding" Value="18,14"/>
      <Setter Property="Margin" Value="0,0,0,12"/>
    </Style>
    <Style x:Key="CardTitle" TargetType="TextBlock">
      <Setter Property="FontSize" Value="14"/>
      <Setter Property="FontWeight" Value="SemiBold"/>
      <Setter Property="Margin" Value="0,0,0,8"/>
    </Style>
    <Style x:Key="Rotulo" TargetType="TextBlock">
      <Setter Property="FontSize" Value="12.5"/>
      <Setter Property="Foreground" Value="#424242"/>
      <Setter Property="Margin" Value="0,0,0,6"/>
    </Style>

    <Style x:Key="BtnPrimary" TargetType="Button">
      <Setter Property="Foreground" Value="White"/>
      <Setter Property="Background" Value="{StaticResource Accent}"/>
      <Setter Property="BorderBrush" Value="{StaticResource Accent}"/>
      <Setter Property="BorderThickness" Value="1"/>
      <Setter Property="Padding" Value="22,0"/>
      <Setter Property="Height" Value="36"/>
      <Setter Property="MinWidth" Value="120"/>
      <Setter Property="FontWeight" Value="SemiBold"/>
      <Setter Property="Cursor" Value="Hand"/>
      <Setter Property="Template">
        <Setter.Value>
          <ControlTemplate TargetType="Button">
            <Border x:Name="Bd" CornerRadius="6" Background="{TemplateBinding Background}"
                    BorderBrush="{TemplateBinding BorderBrush}" BorderThickness="{TemplateBinding BorderThickness}"
                    Padding="{TemplateBinding Padding}">
              <ContentPresenter HorizontalAlignment="Center" VerticalAlignment="Center"/>
            </Border>
            <ControlTemplate.Triggers>
              <Trigger Property="IsMouseOver" Value="True"><Setter TargetName="Bd" Property="Opacity" Value="0.88"/></Trigger>
              <Trigger Property="IsPressed" Value="True"><Setter TargetName="Bd" Property="Opacity" Value="0.75"/></Trigger>
              <Trigger Property="IsEnabled" Value="False"><Setter TargetName="Bd" Property="Opacity" Value="0.4"/></Trigger>
            </ControlTemplate.Triggers>
          </ControlTemplate>
        </Setter.Value>
      </Setter>
    </Style>
    <Style x:Key="BtnSecondary" TargetType="Button" BasedOn="{StaticResource BtnPrimary}">
      <Setter Property="Background" Value="White"/>
      <Setter Property="Foreground" Value="#1F1F1F"/>
      <Setter Property="BorderBrush" Value="#D1D1D1"/>
      <Setter Property="FontWeight" Value="Normal"/>
    </Style>
    <Style x:Key="BtnLink" TargetType="Button">
      <Setter Property="Foreground" Value="{StaticResource Accent}"/>
      <Setter Property="Background" Value="Transparent"/>
      <Setter Property="Cursor" Value="Hand"/>
      <Setter Property="Template">
        <Setter.Value>
          <ControlTemplate TargetType="Button">
            <Border Background="Transparent" Padding="2"><ContentPresenter VerticalAlignment="Center"/></Border>
            <ControlTemplate.Triggers>
              <Trigger Property="IsMouseOver" Value="True"><Setter Property="Foreground" Value="{StaticResource AccentDark}"/></Trigger>
            </ControlTemplate.Triggers>
          </ControlTemplate>
        </Setter.Value>
      </Setter>
    </Style>
    <Style x:Key="BtnChrome" TargetType="Button">
      <Setter Property="Width" Value="44"/>
      <Setter Property="Height" Value="30"/>
      <Setter Property="Background" Value="Transparent"/>
      <Setter Property="Foreground" Value="#444444"/>
      <Setter Property="FontFamily" Value="Segoe MDL2 Assets"/>
      <Setter Property="FontSize" Value="10"/>
      <Setter Property="Template">
        <Setter.Value>
          <ControlTemplate TargetType="Button">
            <Border Background="{TemplateBinding Background}" CornerRadius="4">
              <ContentPresenter HorizontalAlignment="Center" VerticalAlignment="Center"/>
            </Border>
          </ControlTemplate>
        </Setter.Value>
      </Setter>
      <Style.Triggers>
        <Trigger Property="IsMouseOver" Value="True"><Setter Property="Background" Value="#E8E8E8"/></Trigger>
      </Style.Triggers>
    </Style>
    <Style x:Key="BtnClose" TargetType="Button" BasedOn="{StaticResource BtnChrome}">
      <Style.Triggers>
        <Trigger Property="IsMouseOver" Value="True">
          <Setter Property="Background" Value="#C42B1C"/>
          <Setter Property="Foreground" Value="White"/>
        </Trigger>
      </Style.Triggers>
    </Style>

    <Style x:Key="Campo" TargetType="TextBox">
      <Setter Property="Height" Value="34"/>
      <Setter Property="Padding" Value="8,0"/>
      <Setter Property="Template">
        <Setter.Value>
          <ControlTemplate TargetType="TextBox">
            <Border x:Name="Bd" CornerRadius="6" BorderThickness="1" BorderBrush="#D1D1D1" Background="White">
              <ScrollViewer x:Name="PART_ContentHost" Margin="{TemplateBinding Padding}" VerticalAlignment="Center"/>
            </Border>
            <ControlTemplate.Triggers>
              <Trigger Property="IsKeyboardFocused" Value="True">
                <Setter TargetName="Bd" Property="BorderBrush" Value="{StaticResource Accent}"/>
                <Setter TargetName="Bd" Property="BorderThickness" Value="1,1,1,2"/>
              </Trigger>
            </ControlTemplate.Triggers>
          </ControlTemplate>
        </Setter.Value>
      </Setter>
    </Style>
    <Style x:Key="CampoSenha" TargetType="PasswordBox">
      <Setter Property="Height" Value="34"/>
      <Setter Property="Padding" Value="8,0"/>
      <Setter Property="Template">
        <Setter.Value>
          <ControlTemplate TargetType="PasswordBox">
            <Border x:Name="Bd" CornerRadius="6" BorderThickness="1" BorderBrush="#D1D1D1" Background="White">
              <ScrollViewer x:Name="PART_ContentHost" Margin="{TemplateBinding Padding}" VerticalAlignment="Center"/>
            </Border>
            <ControlTemplate.Triggers>
              <Trigger Property="IsKeyboardFocused" Value="True">
                <Setter TargetName="Bd" Property="BorderBrush" Value="{StaticResource Accent}"/>
                <Setter TargetName="Bd" Property="BorderThickness" Value="1,1,1,2"/>
              </Trigger>
            </ControlTemplate.Triggers>
          </ControlTemplate>
        </Setter.Value>
      </Setter>
    </Style>

    <Style x:Key="Toggle" TargetType="CheckBox">
      <Setter Property="Margin" Value="0,7,18,7"/>
      <Setter Property="Cursor" Value="Hand"/>
      <Setter Property="Template">
        <Setter.Value>
          <ControlTemplate TargetType="CheckBox">
            <StackPanel Orientation="Horizontal" Background="Transparent">
              <Border x:Name="Track" Width="38" Height="20" CornerRadius="10" Background="White"
                      BorderBrush="#8A8A8A" BorderThickness="1" VerticalAlignment="Center">
                <Ellipse x:Name="Knob" Width="12" Height="12" Fill="#5F5F5F" HorizontalAlignment="Left" Margin="4,0,0,0"/>
              </Border>
              <ContentPresenter Margin="10,0,0,0" VerticalAlignment="Center"/>
            </StackPanel>
            <ControlTemplate.Triggers>
              <Trigger Property="IsChecked" Value="True">
                <Setter TargetName="Track" Property="Background" Value="{StaticResource Accent}"/>
                <Setter TargetName="Track" Property="BorderBrush" Value="{StaticResource Accent}"/>
                <Setter TargetName="Knob" Property="Fill" Value="White"/>
                <Setter TargetName="Knob" Property="HorizontalAlignment" Value="Right"/>
                <Setter TargetName="Knob" Property="Margin" Value="0,0,4,0"/>
              </Trigger>
              <Trigger Property="IsEnabled" Value="False"><Setter Property="Opacity" Value="0.45"/></Trigger>
            </ControlTemplate.Triggers>
          </ControlTemplate>
        </Setter.Value>
      </Setter>
    </Style>

    <Style x:Key="RadioCard" TargetType="RadioButton">
      <Setter Property="Cursor" Value="Hand"/>
      <Setter Property="Template">
        <Setter.Value>
          <ControlTemplate TargetType="RadioButton">
            <Border x:Name="Bd" CornerRadius="8" BorderThickness="1" BorderBrush="#D1D1D1" Background="White" Padding="14,12">
              <Grid>
                <Grid.ColumnDefinitions><ColumnDefinition Width="Auto"/><ColumnDefinition Width="*"/></Grid.ColumnDefinitions>
                <Grid Width="18" Height="18" VerticalAlignment="Top" Margin="0,2,12,0">
                  <Ellipse x:Name="Ring" Stroke="#8A8A8A" StrokeThickness="1.5" Fill="White"/>
                  <Ellipse x:Name="Dot" Width="8" Height="8" Fill="{StaticResource Accent}" Visibility="Collapsed"/>
                </Grid>
                <ContentPresenter Grid.Column="1"/>
              </Grid>
            </Border>
            <ControlTemplate.Triggers>
              <Trigger Property="IsMouseOver" Value="True"><Setter TargetName="Bd" Property="BorderBrush" Value="#9E9E9E"/></Trigger>
              <Trigger Property="IsChecked" Value="True">
                <Setter TargetName="Bd" Property="BorderBrush" Value="{StaticResource Accent}"/>
                <Setter TargetName="Bd" Property="Background" Value="{StaticResource AccentSoft}"/>
                <Setter TargetName="Ring" Property="Stroke" Value="{StaticResource Accent}"/>
                <Setter TargetName="Dot" Property="Visibility" Value="Visible"/>
              </Trigger>
            </ControlTemplate.Triggers>
          </ControlTemplate>
        </Setter.Value>
      </Setter>
    </Style>

    <Style TargetType="ProgressBar">
      <Setter Property="Height" Value="8"/>
      <Setter Property="Foreground" Value="{StaticResource Accent}"/>
      <Setter Property="Background" Value="#E6E6E6"/>
      <Setter Property="BorderThickness" Value="0"/>
    </Style>
  </Window.Resources>

  <Border Margin="14" CornerRadius="10" Background="#FAFAFA">
    <Border.Effect><DropShadowEffect BlurRadius="20" ShadowDepth="2" Opacity="0.28" Color="#000000"/></Border.Effect>
    <Grid>
      <Grid.ColumnDefinitions><ColumnDefinition Width="250"/><ColumnDefinition Width="*"/></Grid.ColumnDefinitions>

      <!-- ===== Barra lateral ===== -->
      <Border x:Name="sidebar" CornerRadius="10,0,0,10">
        <Border.Background>
          <LinearGradientBrush StartPoint="0,0" EndPoint="0.4,1">
            <GradientStop Color="#0F6CBD" Offset="0"/>
            <GradientStop Color="#0A3F73" Offset="1"/>
          </LinearGradientBrush>
        </Border.Background>
        <Grid Margin="26,28,20,22">
          <Grid.RowDefinitions><RowDefinition Height="Auto"/><RowDefinition Height="*"/><RowDefinition Height="Auto"/></Grid.RowDefinitions>
          <StackPanel>
            <Border Width="46" Height="46" CornerRadius="10" Background="#26FFFFFF" HorizontalAlignment="Left">
              <TextBlock Text="&#xE8D4;" FontFamily="Segoe MDL2 Assets" FontSize="22" Foreground="White"
                         HorizontalAlignment="Center" VerticalAlignment="Center"/>
            </Border>
            <TextBlock Text="Migrar Perfil" Foreground="White" FontSize="22" FontWeight="SemiBold" Margin="0,16,0,0"/>
            <TextBlock Text="Domínio → conta local" Foreground="#CCFFFFFF" Margin="0,2,0,0"/>
          </StackPanel>

          <StackPanel Grid.Row="1" Margin="0,40,0,0">
            <StackPanel Orientation="Horizontal" Margin="0,0,0,22">
              <Border x:Name="st1c" Width="30" Height="30" CornerRadius="15">
                <TextBlock x:Name="st1n" FontWeight="SemiBold" HorizontalAlignment="Center" VerticalAlignment="Center"/>
              </Border>
              <StackPanel Margin="12,0,0,0" VerticalAlignment="Center">
                <TextBlock x:Name="st1t" Text="Origem" Foreground="White" FontSize="14"/>
                <TextBlock Text="Perfil a ser copiado" Foreground="#AAFFFFFF" FontSize="11.5"/>
              </StackPanel>
            </StackPanel>
            <StackPanel Orientation="Horizontal" Margin="0,0,0,22">
              <Border x:Name="st2c" Width="30" Height="30" CornerRadius="15">
                <TextBlock x:Name="st2n" FontWeight="SemiBold" HorizontalAlignment="Center" VerticalAlignment="Center"/>
              </Border>
              <StackPanel Margin="12,0,0,0" VerticalAlignment="Center">
                <TextBlock x:Name="st2t" Text="Destino" Foreground="White" FontSize="14"/>
                <TextBlock Text="Conta local" Foreground="#AAFFFFFF" FontSize="11.5"/>
              </StackPanel>
            </StackPanel>
            <StackPanel Orientation="Horizontal" Margin="0,0,0,22">
              <Border x:Name="st3c" Width="30" Height="30" CornerRadius="15">
                <TextBlock x:Name="st3n" FontWeight="SemiBold" HorizontalAlignment="Center" VerticalAlignment="Center"/>
              </Border>
              <StackPanel Margin="12,0,0,0" VerticalAlignment="Center">
                <TextBlock x:Name="st3t" Text="Itens" Foreground="White" FontSize="14"/>
                <TextBlock Text="O que copiar" Foreground="#AAFFFFFF" FontSize="11.5"/>
              </StackPanel>
            </StackPanel>
            <StackPanel Orientation="Horizontal">
              <Border x:Name="st4c" Width="30" Height="30" CornerRadius="15">
                <TextBlock x:Name="st4n" FontWeight="SemiBold" HorizontalAlignment="Center" VerticalAlignment="Center"/>
              </Border>
              <StackPanel Margin="12,0,0,0" VerticalAlignment="Center">
                <TextBlock x:Name="st4t" Text="Migração" Foreground="White" FontSize="14"/>
                <TextBlock Text="Revisar e copiar" Foreground="#AAFFFFFF" FontSize="11.5"/>
              </StackPanel>
            </StackPanel>
          </StackPanel>

          <TextBlock x:Name="txtPc" Grid.Row="2" Foreground="#AAFFFFFF" FontSize="11.5" TextWrapping="Wrap"/>
        </Grid>
      </Border>

      <!-- ===== Conteúdo ===== -->
      <Grid Grid.Column="1">
        <Grid.RowDefinitions>
          <RowDefinition Height="Auto"/><RowDefinition Height="Auto"/><RowDefinition Height="*"/><RowDefinition Height="Auto"/>
        </Grid.RowDefinitions>

        <Grid x:Name="titleBar" Background="Transparent" Height="40">
          <StackPanel Orientation="Horizontal" HorizontalAlignment="Right" VerticalAlignment="Top" Margin="0,6,8,0">
            <Button x:Name="btnMin" Style="{StaticResource BtnChrome}" Content="&#xE921;"/>
            <Button x:Name="btnX" Style="{StaticResource BtnClose}" Content="&#xE8BB;"/>
          </StackPanel>
        </Grid>

        <StackPanel Grid.Row="1" Margin="36,0,36,16">
          <TextBlock x:Name="txtTitulo" FontSize="24" FontWeight="SemiBold"/>
          <TextBlock x:Name="txtSub" Foreground="{StaticResource Muted}" Margin="0,4,0,0" TextWrapping="Wrap"/>
        </StackPanel>

        <Grid Grid.Row="2" Margin="36,0,36,0">

          <!-- Passo 1: origem -->
          <Grid x:Name="pg1">
            <Grid.RowDefinitions><RowDefinition Height="Auto"/><RowDefinition Height="*"/></Grid.RowDefinitions>
            <DockPanel Margin="0,0,0,10">
              <Button x:Name="btnAtualizar" DockPanel.Dock="Right" Style="{StaticResource BtnLink}">
                <StackPanel Orientation="Horizontal">
                  <TextBlock Text="&#xE72C;" FontFamily="Segoe MDL2 Assets" FontSize="12" VerticalAlignment="Center" Margin="0,0,6,0"/>
                  <TextBlock Text="Atualizar lista"/>
                </StackPanel>
              </Button>
              <TextBlock x:Name="txtPastaUsers" Foreground="{StaticResource Muted}" VerticalAlignment="Center"/>
            </DockPanel>
            <ListBox x:Name="lstOrigem" Grid.Row="1" BorderThickness="0" Background="Transparent"
                     ScrollViewer.HorizontalScrollBarVisibility="Disabled">
              <ListBox.ItemContainerStyle>
                <Style TargetType="ListBoxItem">
                  <Setter Property="Margin" Value="0,0,4,8"/>
                  <Setter Property="Cursor" Value="Hand"/>
                  <Setter Property="Template">
                    <Setter.Value>
                      <ControlTemplate TargetType="ListBoxItem">
                        <Border x:Name="Bd" CornerRadius="8" BorderThickness="1" BorderBrush="#E0E0E0" Background="White" Padding="14,10">
                          <ContentPresenter/>
                        </Border>
                        <ControlTemplate.Triggers>
                          <Trigger Property="IsMouseOver" Value="True"><Setter TargetName="Bd" Property="BorderBrush" Value="#9E9E9E"/></Trigger>
                          <Trigger Property="IsSelected" Value="True">
                            <Setter TargetName="Bd" Property="BorderBrush" Value="{StaticResource Accent}"/>
                            <Setter TargetName="Bd" Property="Background" Value="{StaticResource AccentSoft}"/>
                          </Trigger>
                        </ControlTemplate.Triggers>
                      </ControlTemplate>
                    </Setter.Value>
                  </Setter>
                </Style>
              </ListBox.ItemContainerStyle>
              <ListBox.ItemTemplate>
                <DataTemplate>
                  <Grid>
                    <Grid.ColumnDefinitions><ColumnDefinition Width="Auto"/><ColumnDefinition Width="*"/><ColumnDefinition Width="Auto"/></Grid.ColumnDefinitions>
                    <Border Width="36" Height="36" CornerRadius="18" Background="#DCEAF8" Margin="0,0,12,0">
                      <TextBlock Text="&#xE77B;" FontFamily="Segoe MDL2 Assets" FontSize="16" Foreground="#0F6CBD"
                                 HorizontalAlignment="Center" VerticalAlignment="Center"/>
                    </Border>
                    <StackPanel Grid.Column="1" VerticalAlignment="Center">
                      <TextBlock Text="{Binding Nome}" FontSize="14" FontWeight="SemiBold"/>
                      <TextBlock Text="{Binding Detalhe}" Foreground="#666666" FontSize="12" TextTrimming="CharacterEllipsis"/>
                    </StackPanel>
                    <Border Grid.Column="2" CornerRadius="10" Padding="9,2,9,3" Background="{Binding BadgeCor}" VerticalAlignment="Center" Margin="10,0,0,0">
                      <TextBlock Text="{Binding Badge}" FontSize="11" Foreground="White"/>
                    </Border>
                  </Grid>
                </DataTemplate>
              </ListBox.ItemTemplate>
            </ListBox>
          </Grid>

          <!-- Passo 2: destino -->
          <StackPanel x:Name="pg2" Visibility="Collapsed">
            <Grid Margin="0,0,0,12">
              <Grid.ColumnDefinitions><ColumnDefinition/><ColumnDefinition Width="12"/><ColumnDefinition/></Grid.ColumnDefinitions>
              <RadioButton x:Name="rbNova" Style="{StaticResource RadioCard}" GroupName="dest" IsChecked="True">
                <StackPanel>
                  <TextBlock Text="Criar nova conta local" FontWeight="SemiBold" FontSize="14"/>
                  <TextBlock Text="Cria a conta e o perfil dela agora" Foreground="{StaticResource Muted}" FontSize="12" Margin="0,2,0,0"/>
                </StackPanel>
              </RadioButton>
              <RadioButton x:Name="rbExistente" Grid.Column="2" Style="{StaticResource RadioCard}" GroupName="dest">
                <StackPanel>
                  <TextBlock Text="Usar conta local existente" FontWeight="SemiBold" FontSize="14"/>
                  <TextBlock Text="Escolha uma conta já criada neste PC" Foreground="{StaticResource Muted}" FontSize="12" Margin="0,2,0,0"/>
                </StackPanel>
              </RadioButton>
            </Grid>
            <Border Style="{StaticResource Card}" Padding="20,18">
              <Grid>
                <StackPanel x:Name="pnlNova">
                  <Grid>
                    <Grid.ColumnDefinitions><ColumnDefinition/><ColumnDefinition Width="16"/><ColumnDefinition/></Grid.ColumnDefinitions>
                    <Grid.RowDefinitions><RowDefinition Height="Auto"/><RowDefinition Height="Auto"/></Grid.RowDefinitions>
                    <StackPanel>
                      <TextBlock Text="Usuário (até 20 caracteres)" Style="{StaticResource Rotulo}"/>
                      <TextBox x:Name="txtUser" Style="{StaticResource Campo}" MaxLength="20"/>
                    </StackPanel>
                    <StackPanel Grid.Column="2">
                      <TextBlock Text="Nome completo (opcional)" Style="{StaticResource Rotulo}"/>
                      <TextBox x:Name="txtNome" Style="{StaticResource Campo}"/>
                    </StackPanel>
                    <StackPanel Grid.Row="1" Margin="0,14,0,0">
                      <TextBlock Text="Senha" Style="{StaticResource Rotulo}"/>
                      <PasswordBox x:Name="pwdSenha" Style="{StaticResource CampoSenha}"/>
                    </StackPanel>
                    <StackPanel Grid.Row="1" Grid.Column="2" Margin="0,14,0,0">
                      <TextBlock Text="Confirmar senha" Style="{StaticResource Rotulo}"/>
                      <PasswordBox x:Name="pwdConf" Style="{StaticResource CampoSenha}"/>
                    </StackPanel>
                  </Grid>
                  <WrapPanel Margin="0,14,0,0">
                    <CheckBox x:Name="chkAdmin" Style="{StaticResource Toggle}" Content="Administrador"/>
                    <CheckBox x:Name="chkNaoExpira" Style="{StaticResource Toggle}" Content="Senha nunca expira" IsChecked="True"/>
                    <CheckBox x:Name="chkTrocar" Style="{StaticResource Toggle}" Content="Trocar senha no 1º logon"/>
                  </WrapPanel>
                </StackPanel>
                <StackPanel x:Name="pnlExistente" Visibility="Collapsed">
                  <TextBlock Text="Conta local" Style="{StaticResource Rotulo}"/>
                  <ComboBox x:Name="cmbDestino" Height="34" VerticalContentAlignment="Center" Padding="8,0"/>
                  <TextBlock Foreground="{StaticResource Muted}" FontSize="12" Margin="0,12,0,0" TextWrapping="Wrap"
                             Text="Os arquivos vão para a pasta de perfil dessa conta. Se ela nunca fez logon, o perfil é criado automaticamente."/>
                </StackPanel>
              </Grid>
            </Border>
          </StackPanel>

          <!-- Passo 3: itens -->
          <ScrollViewer x:Name="pg3" Visibility="Collapsed" VerticalScrollBarVisibility="Auto">
            <StackPanel Margin="0,0,6,0">
              <StackPanel Orientation="Horizontal" HorizontalAlignment="Right" Margin="0,0,0,8">
                <Button x:Name="btnTodos" Style="{StaticResource BtnLink}" Content="Marcar todos"/>
                <Button x:Name="btnNenhum" Style="{StaticResource BtnLink}" Content="Desmarcar todos" Margin="16,0,0,0"/>
              </StackPanel>
              <Border Style="{StaticResource Card}">
                <StackPanel>
                  <TextBlock Text="Pastas do usuário" Style="{StaticResource CardTitle}"/>
                  <UniformGrid x:Name="pnlPastas" Columns="3"/>
                </StackPanel>
              </Border>
              <Border Style="{StaticResource Card}">
                <StackPanel>
                  <TextBlock Text="Navegadores e e-mail" Style="{StaticResource CardTitle}"/>
                  <UniformGrid x:Name="pnlNav" Columns="2"/>
                </StackPanel>
              </Border>
              <Border Style="{StaticResource Card}">
                <StackPanel>
                  <TextBlock Text="Extras" Style="{StaticResource CardTitle}"/>
                  <StackPanel x:Name="pnlExtras"/>
                </StackPanel>
              </Border>
            </StackPanel>
          </ScrollViewer>

          <!-- Passo 4: revisão e progresso -->
          <Grid x:Name="pg4" Visibility="Collapsed">
            <Grid.RowDefinitions><RowDefinition Height="Auto"/><RowDefinition Height="Auto"/><RowDefinition Height="*"/></Grid.RowDefinitions>
            <Border Style="{StaticResource Card}">
              <Grid>
                <Grid.ColumnDefinitions><ColumnDefinition Width="80"/><ColumnDefinition Width="*"/></Grid.ColumnDefinitions>
                <Grid.RowDefinitions><RowDefinition Height="Auto"/><RowDefinition Height="Auto"/><RowDefinition Height="Auto"/></Grid.RowDefinitions>
                <TextBlock Text="Origem" Foreground="{StaticResource Muted}"/>
                <TextBlock x:Name="txtResOrigem" Grid.Column="1" TextWrapping="Wrap" FontWeight="SemiBold"/>
                <TextBlock Grid.Row="1" Text="Destino" Foreground="{StaticResource Muted}" Margin="0,8,0,0"/>
                <TextBlock x:Name="txtResDestino" Grid.Row="1" Grid.Column="1" TextWrapping="Wrap" FontWeight="SemiBold" Margin="0,8,0,0"/>
                <TextBlock Grid.Row="2" Text="Itens" Foreground="{StaticResource Muted}" Margin="0,8,0,0"/>
                <TextBlock x:Name="txtResItens" Grid.Row="2" Grid.Column="1" TextWrapping="Wrap" Margin="0,8,0,0"/>
              </Grid>
            </Border>

            <StackPanel x:Name="pnlProgresso" Grid.Row="1" Visibility="Collapsed" Margin="0,2,0,12">
              <DockPanel>
                <TextBlock x:Name="txtContagem" DockPanel.Dock="Right" Foreground="{StaticResource Muted}"/>
                <TextBlock x:Name="txtAtual" FontWeight="SemiBold" TextTrimming="CharacterEllipsis"/>
              </DockPanel>
              <ProgressBar x:Name="pbar" Margin="0,8,0,0"/>
            </StackPanel>

            <Border x:Name="pnlResultado" Grid.Row="1" Visibility="Collapsed" Style="{StaticResource Card}">
              <Grid>
                <Grid.ColumnDefinitions><ColumnDefinition Width="Auto"/><ColumnDefinition Width="*"/></Grid.ColumnDefinitions>
                <TextBlock x:Name="icoRes" FontFamily="Segoe MDL2 Assets" FontSize="28" Margin="0,2,16,0" VerticalAlignment="Top"/>
                <StackPanel Grid.Column="1">
                  <TextBlock x:Name="txtResTitulo" FontSize="15" FontWeight="SemiBold"/>
                  <TextBlock x:Name="txtResMsg" Foreground="{StaticResource Muted}" TextWrapping="Wrap" Margin="0,2,0,8"/>
                  <StackPanel Orientation="Horizontal">
                    <Button x:Name="btnLogs" Style="{StaticResource BtnLink}" Content="Abrir pasta de logs"/>
                    <Button x:Name="btnOutro" Style="{StaticResource BtnLink}" Content="Migrar outro perfil" Margin="18,0,0,0"/>
                  </StackPanel>
                </StackPanel>
              </Grid>
            </Border>

            <TextBox x:Name="txtLog" Grid.Row="2" Visibility="Collapsed" IsReadOnly="True" TextWrapping="NoWrap"
                     VerticalScrollBarVisibility="Auto" HorizontalScrollBarVisibility="Auto"
                     FontFamily="Consolas" FontSize="11.5" Background="#F3F3F3" BorderBrush="#E0E0E0" Padding="8"/>
          </Grid>
        </Grid>

        <Border Grid.Row="3" BorderBrush="{StaticResource Line}" BorderThickness="0,1,0,0" Padding="36,14" Margin="0,12,0,0">
          <Grid>
            <TextBlock x:Name="txtErro" Foreground="#C42B1C" VerticalAlignment="Center" TextWrapping="Wrap" Margin="0,0,270,0"/>
            <StackPanel Orientation="Horizontal" HorizontalAlignment="Right">
              <Button x:Name="btnVoltar" Style="{StaticResource BtnSecondary}" Content="Voltar" Margin="0,0,10,0"/>
              <Button x:Name="btnAvancar" Style="{StaticResource BtnPrimary}" Content="Avançar"/>
            </StackPanel>
          </Grid>
        </Border>
      </Grid>
    </Grid>
  </Border>
</Window>
'@

try {
    $win = [Windows.Markup.XamlReader]::Load((New-Object System.Xml.XmlNodeReader $xaml))
} catch {
    [System.Windows.MessageBox]::Show("Erro ao montar a interface:`n`n$($_.Exception.Message)", 'Migrar Perfil', 'OK', 'Error') | Out-Null
    exit 1
}

$ui = @{}
foreach ($m in [regex]::Matches($xaml.OuterXml, 'x:Name="([^"]+)"')) {
    $n = $m.Groups[1].Value
    $ui[$n] = $win.FindName($n)
}

# esconde a janela preta do PowerShell
[void][MigNative]::ShowWindow([MigNative]::GetConsoleWindow(), 0)

# ======================================================================= Utilitários
$bc   = New-Object System.Windows.Media.BrushConverter
$fSeg = New-Object System.Windows.Media.FontFamily 'Segoe UI'
$fIco = New-Object System.Windows.Media.FontFamily 'Segoe MDL2 Assets'
function Brush([string]$hex) { return $bc.ConvertFromString($hex) }

function Update-UI {
    $win.Dispatcher.Invoke([Action]{ }, [System.Windows.Threading.DispatcherPriority]::Background)
}

function Write-Log {
    param([string]$Msg, [string]$Nivel = 'INFO')
    if ($Nivel -eq 'INFO') { $linha = '[{0:HH:mm:ss}] {1}' -f (Get-Date), $Msg }
    else                   { $linha = '[{0:HH:mm:ss}] [{1}] {2}' -f (Get-Date), $Nivel, $Msg }
    $ui.txtLog.AppendText($linha + [Environment]::NewLine)
    $ui.txtLog.ScrollToEnd()
    if ($script:LogFile) { Add-Content -LiteralPath $script:LogFile -Value $linha -Encoding UTF8 }
    Update-UI
}

function Show-Erro([string]$msg) { $ui.txtErro.Text = $msg }

# ======================================================================= Lógica de cópia
function Invoke-Robocopy {
    param([string]$Origem, [string]$Destino, [string[]]$Arquivos = @(), [string[]]$Opcoes = @())
    $lista = @("`"$Origem`"", "`"$Destino`"") + $Arquivos + $Opcoes +
             @('/R:1', '/W:1', '/NP', '/NDL', '/NFL', '/XJ', "/LOG+:`"$script:RoboLog`"")
    $p = Start-Process -FilePath 'robocopy.exe' -ArgumentList ($lista -join ' ') -WindowStyle Hidden -PassThru
    $null = $p.Handle   # garante que o ExitCode fique disponível
    while (-not $p.HasExited) {
        Update-UI
        Start-Sleep -Milliseconds 120
    }
    $p.WaitForExit()
    return $p.ExitCode
}

function Get-PerfilLocal {
    # Retorna a pasta de perfil da conta local; cria o perfil se ainda não existir.
    param($Usuario)
    $sid = $Usuario.SID.Value
    $key = "HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\ProfileList\$sid"
    $p = (Get-ItemProperty -LiteralPath $key -ErrorAction SilentlyContinue).ProfileImagePath
    if ($p) { return [Environment]::ExpandEnvironmentVariables($p) }

    $sb = New-Object System.Text.StringBuilder 260
    $hr = [MigNative]::CreateProfile($sid, $Usuario.Name, $sb, 260)
    if ($hr -eq 0) { return $sb.ToString() }
    if ($hr -eq -2147024713) {   # 0x800700B7 = perfil já existe
        $p = (Get-ItemProperty -LiteralPath $key -ErrorAction SilentlyContinue).ProfileImagePath
        if ($p) { return [Environment]::ExpandEnvironmentVariables($p) }
    }
    throw ('Não foi possível criar o perfil da conta (CreateProfile 0x{0:X8}).' -f $hr)
}

function Add-AoGrupo {
    param([string]$SidGrupo, [string]$Usuario)
    try {
        Add-LocalGroupMember -SID $SidGrupo -Member $Usuario -ErrorAction Stop
    } catch {
        if ($_.Exception.Message -match 'already|já') { return }
        $nomeGrupo = (New-Object Security.Principal.SecurityIdentifier $SidGrupo).Translate([Security.Principal.NTAccount]).Value.Split('\')[-1]
        $null = & net.exe localgroup "$nomeGrupo" "$Usuario" /add 2>&1
    }
}

function Get-Tarefas {
    param([string]$Src, [string]$Dst, [string[]]$Ids)
    $t = New-Object System.Collections.ArrayList
    $copiaPasta = @('/E', '/COPY:DAT', '/DCOPY:T')

    foreach ($id in $Ids) {
        $texto = ($Itens | Where-Object { $_.Id -eq $id }).Texto
        if ($PastasStd -contains $id) {
            [void]$t.Add(@{ Nome = $texto; Origem = "$Src\$id"; Destino = "$Dst\$id"; Opcoes = $copiaPasta })
            continue
        }
        switch ($id) {
            'Chrome' {
                [void]$t.Add(@{ Nome = $texto; Origem = "$Src\AppData\Local\Google\Chrome\User Data\Default"
                                Destino = "$Dst\AppData\Local\Google\Chrome\User Data\Default"
                                Arquivos = @('Bookmarks'); Opcoes = @('/COPY:DAT') })
            }
            'Edge' {
                [void]$t.Add(@{ Nome = $texto; Origem = "$Src\AppData\Local\Microsoft\Edge\User Data\Default"
                                Destino = "$Dst\AppData\Local\Microsoft\Edge\User Data\Default"
                                Arquivos = @('Bookmarks'); Opcoes = @('/COPY:DAT') })
            }
            'Firefox' {
                [void]$t.Add(@{ Nome = $texto; Origem = "$Src\AppData\Roaming\Mozilla\Firefox"
                                Destino = "$Dst\AppData\Roaming\Mozilla\Firefox"; Opcoes = $copiaPasta })
            }
            'PST' {
                [void]$t.Add(@{ Nome = $texto; Origem = "$Src\AppData\Local\Microsoft\Outlook"
                                Destino = "$Dst\Documents\Outlook (perfil antigo)"
                                Arquivos = @('*.pst'); Opcoes = @('/S', '/COPY:DAT') })
            }
            'Raiz' {
                [void]$t.Add(@{ Nome = 'Arquivos soltos na raiz'; Origem = $Src; Destino = "$Dst\Documents\Raiz do perfil antigo"
                                Opcoes = @('/COPY:DAT', '/XA:S', '/XF', 'ntuser*', 'UsrClass*', 'desktop.ini') })
            }
            'Outras' {
                Get-ChildItem -LiteralPath $Src -Directory -Force -ErrorAction SilentlyContinue |
                    Where-Object { -not ($_.Attributes -band [IO.FileAttributes]::ReparsePoint) -and
                                   $NaoOutras -notcontains $_.Name -and $_.Name -notlike 'OneDrive*' } |
                    ForEach-Object {
                        [void]$t.Add(@{ Nome = "Pasta $($_.Name)"; Origem = $_.FullName
                                        Destino = Join-Path $Dst $_.Name; Opcoes = $copiaPasta })
                    }
            }
        }
    }
    return ,$t
}

# ======================================================================= Telas
function Carregar-Origens {
    $script:Perfis = @(Get-CimInstance Win32_UserProfile -ErrorAction SilentlyContinue)
    $dirs = Get-ChildItem -LiteralPath $UsersRoot -Directory -Force -ErrorAction SilentlyContinue |
            Where-Object { $IgnorarPerf -notcontains $_.Name -and -not ($_.Attributes -band [IO.FileAttributes]::ReparsePoint) } |
            Sort-Object Name

    $lista = foreach ($d in $dirs) {
        $prof = $script:Perfis | Where-Object { $_.LocalPath -eq $d.FullName } | Select-Object -First 1
        if ($prof) {
            $conta = $prof.SID
            try { $conta = (New-Object Security.Principal.SecurityIdentifier $prof.SID).Translate([Security.Principal.NTAccount]).Value } catch { }
            $uso = if ($prof.LastUseTime) { '{0:dd/MM/yyyy HH:mm}' -f $prof.LastUseTime } else { 'sem data' }
            $detalhe = "$conta  •  último uso $uso"
            if     ($prof.Loaded)                          { $badge = 'Em uso';         $cor = '#C42B1C' }
            elseif ($conta -match '^S-1-')                 { $badge = 'Conta removida'; $cor = '#8A6D00' }
            elseif ($conta -like "$env:COMPUTERNAME\*")    { $badge = 'Local';          $cor = '#5C5C5C' }
            else                                           { $badge = 'Domínio';        $cor = '#0F6CBD' }
        } else {
            $detalhe = 'Sem registro no Windows - só a pasta'
            $badge = 'Só a pasta'; $cor = '#8A6D00'
        }
        [pscustomobject]@{ Nome = $d.Name; Caminho = $d.FullName; Detalhe = $detalhe; Badge = $badge; BadgeCor = $cor }
    }
    $ui.lstOrigem.ItemsSource = @($lista)
}

function Carregar-Destinos {
    $sel = $ui.cmbDestino.SelectedItem
    $ui.cmbDestino.Items.Clear()
    Get-LocalUser | Where-Object { $_.Enabled } | Sort-Object Name | ForEach-Object { [void]$ui.cmbDestino.Items.Add($_.Name) }
    if ($sel -and $ui.cmbDestino.Items.Contains($sel)) { $ui.cmbDestino.SelectedItem = $sel }
    elseif ($ui.cmbDestino.Items.Count -gt 0) { $ui.cmbDestino.SelectedIndex = 0 }
}

function Desenhar-Passos([int]$atual) {
    for ($i = 1; $i -le 4; $i++) {
        $c = $ui["st${i}c"]; $n = $ui["st${i}n"]; $t = $ui["st${i}t"]
        if ($i -lt $atual) {
            $c.Background = Brush '#FFFFFF'; $n.FontFamily = $fIco; $n.Text = [string][char]0xE73E
            $n.Foreground = Brush '#0F6CBD'; $t.Opacity = 1; $t.FontWeight = [System.Windows.FontWeights]::Normal
        } elseif ($i -eq $atual) {
            $c.Background = Brush '#FFFFFF'; $n.FontFamily = $fSeg; $n.Text = "$i"
            $n.Foreground = Brush '#0F6CBD'; $t.Opacity = 1; $t.FontWeight = [System.Windows.FontWeights]::SemiBold
        } else {
            $c.Background = Brush '#33FFFFFF'; $n.FontFamily = $fSeg; $n.Text = "$i"
            $n.Foreground = Brush '#FFFFFF'; $t.Opacity = 0.7; $t.FontWeight = [System.Windows.FontWeights]::Normal
        }
    }
}

function Ir-Para([int]$n) {
    $script:Passo = $n
    foreach ($i in 1..4) { $ui["pg$i"].Visibility = $(if ($i -eq $n) { 'Visible' } else { 'Collapsed' }) }
    $ui.txtTitulo.Text = $Titulos[$n][0]
    $ui.txtSub.Text    = $Titulos[$n][1]
    $ui.btnVoltar.Visibility = $(if ($n -gt 1) { 'Visible' } else { 'Collapsed' })
    $ui.btnAvancar.Content   = $(if ($n -eq 4) { 'Iniciar migração' } else { 'Avançar' })
    Show-Erro ''
    Desenhar-Passos $n
}

function Sugerir-Usuario {
    if (-not [string]::IsNullOrWhiteSpace($ui.txtUser.Text)) { return }
    $o = $ui.lstOrigem.SelectedItem
    if (-not $o) { return }
    $sug = $o.Nome
    if ($sug.Length -gt 20) { $sug = $sug.Substring(0, 20) }
    $ui.txtUser.Text = $sug.TrimEnd('.')
}

function Validar-Destino {
    if ($ui.rbNova.IsChecked) {
        $n = $ui.txtUser.Text.Trim()
        if ([string]::IsNullOrWhiteSpace($n))              { return 'Informe o nome do usuário.' }
        if ($n.Length -gt 20)                               { return 'O nome do usuário pode ter no máximo 20 caracteres.' }
        if ($n -match '["/\\\[\]:;|=,+*?<>@]' -or $n.EndsWith('.')) { return 'O nome do usuário tem caracteres inválidos.' }
        if (Get-LocalUser -Name $n -ErrorAction SilentlyContinue)    { return "Já existe a conta local '$n'. Use a opção de conta existente." }
        if ($ui.pwdSenha.Password.Length -eq 0)             { return 'Informe uma senha.' }
        if ($ui.pwdSenha.Password -ne $ui.pwdConf.Password) { return 'As senhas não conferem.' }
    } else {
        if (-not $ui.cmbDestino.SelectedItem)               { return 'Escolha a conta local de destino.' }
    }
    return $null
}

function Montar-Resumo {
    $o = $ui.lstOrigem.SelectedItem
    $ui.txtResOrigem.Text = $o.Caminho
    if ($ui.rbNova.IsChecked) {
        $extra = if ($ui.chkAdmin.IsChecked) { ' (administrador)' } else { '' }
        $ui.txtResDestino.Text = "Nova conta local '$($ui.txtUser.Text.Trim())'$extra"
    } else {
        $ui.txtResDestino.Text = "Conta local existente '$($ui.cmbDestino.SelectedItem)'"
    }
    $ui.txtResItens.Text = (@($script:Checks | Where-Object { $_.IsChecked } | ForEach-Object { $_.Tag.Texto }) -join ', ')
}

function Reiniciar {
    $script:Concluido = $false
    $ui.pnlResultado.Visibility = 'Collapsed'
    $ui.pnlProgresso.Visibility = 'Collapsed'
    $ui.txtLog.Visibility = 'Collapsed'
    $ui.txtLog.Clear()
    $ui.txtUser.Clear(); $ui.txtNome.Clear(); $ui.pwdSenha.Clear(); $ui.pwdConf.Clear()
    $ui.chkAdmin.IsChecked = $false
    $ui.btnAvancar.IsEnabled = $true
    Carregar-Origens
    Carregar-Destinos
    Ir-Para 1
}

# ======================================================================= Migração
function Iniciar-Migracao {
    $origem = $ui.lstOrigem.SelectedItem
    $src    = $origem.Caminho
    $ids    = @($script:Checks | Where-Object { $_.IsChecked } | ForEach-Object { $_.Tag.Id })
    $nova   = [bool]$ui.rbNova.IsChecked
    $nome   = if ($nova) { $ui.txtUser.Text.Trim() } else { [string]$ui.cmbDestino.SelectedItem }

    $script:Rodando = $true
    $script:Erros   = 0
    $falha          = $null
    Show-Erro ''
    $ui.btnVoltar.Visibility    = 'Collapsed'
    $ui.btnAvancar.IsEnabled    = $false
    $ui.pnlProgresso.Visibility = 'Visible'
    $ui.txtLog.Visibility       = 'Visible'
    $ui.txtLog.Clear()
    $ui.pbar.IsIndeterminate    = $true
    $ui.txtAtual.Text           = 'Preparando...'
    $ui.txtContagem.Text        = ''

    try {
        if (-not (Test-Path -LiteralPath $LogDir)) { New-Item -ItemType Directory -Path $LogDir | Out-Null }
        $stamp = Get-Date -Format 'yyyyMMdd_HHmmss'
        $base  = "${stamp}_$($origem.Nome)_para_$nome" -replace '[\\/:*?"<>|]', '_'
        $script:LogFile = Join-Path $LogDir "$base.log"
        $script:RoboLog = Join-Path $LogDir "$base-robocopy.log"
        Write-Log "Computador: $env:COMPUTERNAME"
        Write-Log "Origem: $src"
        if ($origem.Badge -eq 'Em uso') { Write-Log 'O usuário de origem está logado. Arquivos abertos (ex.: .pst) podem falhar.' 'AVISO' }

        if ($nova) {
            $ui.txtAtual.Text = "Criando a conta '$nome'..."
            Write-Log "Criando conta local '$nome'..."
            $params = @{
                Name                = $nome
                Password            = $ui.pwdSenha.SecurePassword
                Description         = "Migrada de $($origem.Nome) em $(Get-Date -Format 'dd/MM/yyyy')"
                AccountNeverExpires = $true
            }
            if (-not [string]::IsNullOrWhiteSpace($ui.txtNome.Text)) { $params.FullName = $ui.txtNome.Text.Trim() }
            if ($ui.chkNaoExpira.IsChecked -and -not $ui.chkTrocar.IsChecked) { $params.PasswordNeverExpires = $true }
            New-LocalUser @params -ErrorAction Stop | Out-Null
            Add-AoGrupo 'S-1-5-32-545' $nome                       # Usuários
            if ($ui.chkAdmin.IsChecked) { Add-AoGrupo 'S-1-5-32-544' $nome; Write-Log 'Adicionada ao grupo Administradores.' }
            if ($ui.chkTrocar.IsChecked) {
                $adsi = [ADSI]"WinNT://$env:COMPUTERNAME/$nome,user"
                $adsi.PasswordExpired = 1
                $adsi.SetInfo()
                Write-Log 'Troca de senha exigida no primeiro logon.'
            }
            $ui.pwdSenha.Clear(); $ui.pwdConf.Clear()
        }

        $ui.txtAtual.Text = 'Preparando o perfil de destino...'
        $usuario = Get-LocalUser -Name $nome -ErrorAction Stop
        $dst = Get-PerfilLocal $usuario
        Write-Log "Destino: $dst"
        if ($dst.TrimEnd('\') -ieq $src.TrimEnd('\')) { throw 'Origem e destino são a mesma pasta.' }

        foreach ($b in @(@{ N = 'Chrome'; P = 'Google\Chrome\User Data' }, @{ N = 'Edge'; P = 'Microsoft\Edge\User Data' })) {
            if ($ids -contains $b.N) {
                $extras = Get-ChildItem -LiteralPath "$src\AppData\Local\$($b.P)" -Directory -Filter 'Profile *' -ErrorAction SilentlyContinue
                if ($extras) { Write-Log "$($b.N) tem perfis extras ($($extras.Name -join ', ')); só o Default é copiado." 'AVISO' }
            }
        }

        $tarefas = Get-Tarefas -Src $src -Dst $dst -Ids $ids
        $total = [Math]::Max(1, $tarefas.Count)
        $ui.pbar.IsIndeterminate = $false
        $ui.pbar.Maximum = $total
        $ui.pbar.Value = 0
        $i = 0

        foreach ($t in $tarefas) {
            $i++
            $ui.txtAtual.Text    = "Copiando: $($t.Nome)"
            $ui.txtContagem.Text = "$i de $total"
            Update-UI
            if (-not (Test-Path -LiteralPath $t.Origem)) {
                Write-Log "$($t.Nome): não existe na origem, pulando."
            } else {
                Write-Log "Copiando $($t.Nome)..."
                $arq  = if ($t.Arquivos) { $t.Arquivos } else { @() }
                $code = Invoke-Robocopy -Origem $t.Origem -Destino $t.Destino -Arquivos $arq -Opcoes $t.Opcoes
                if     ($code -ge 8) { Write-Log "$($t.Nome): ERRO (robocopy $code) - veja o log do robocopy." 'ERRO'; $script:Erros++ }
                elseif ($code -eq 0) { Write-Log "$($t.Nome): nada novo para copiar." }
                else                 { Write-Log "$($t.Nome): OK." }
            }
            $ui.pbar.Value = $i
        }
        Write-Log $(if ($script:Erros -eq 0) { 'Concluído sem erros.' } else { "Concluído com $($script:Erros) erro(s)." })
    } catch {
        $falha = $_.Exception.Message
        Write-Log $falha 'ERRO'
    } finally {
        $script:Rodando   = $false
        $script:Concluido = $true
        $ui.pbar.IsIndeterminate    = $false
        $ui.pnlProgresso.Visibility = 'Collapsed'
        $ui.pnlResultado.Visibility = 'Visible'
        if ($falha) {
            $ui.icoRes.Text = [string][char]0xEA39; $ui.icoRes.Foreground = Brush '#C42B1C'
            $ui.txtResTitulo.Text = 'A migração não foi concluída'
            $ui.txtResMsg.Text    = $falha
        } elseif ($script:Erros -gt 0) {
            $ui.icoRes.Text = [string][char]0xE7BA; $ui.icoRes.Foreground = Brush '#BC4B09'
            $ui.txtResTitulo.Text = "Concluída com $($script:Erros) erro(s)"
            $ui.txtResMsg.Text    = 'Alguns itens não foram copiados. Veja o log do robocopy na pasta de logs.'
        } else {
            $ui.icoRes.Text = [string][char]0xE930; $ui.icoRes.Foreground = Brush '#107C10'
            $ui.txtResTitulo.Text = 'Migração concluída'
            $ui.txtResMsg.Text    = "Faça logon com '$nome' e confira os arquivos."
            Desenhar-Passos 5
        }
        $ui.btnAvancar.Content   = 'Concluir'
        $ui.btnAvancar.IsEnabled = $true
    }
}

# ======================================================================= Montagem e eventos
$ui.txtPc.Text         = "Computador: $env:COMPUTERNAME`nExecutando como: $env:USERNAME"
$ui.txtPastaUsers.Text = "Pastas encontradas em $UsersRoot"

foreach ($item in $Itens) {
    $cb = New-Object System.Windows.Controls.CheckBox
    $cb.Content   = $item.Texto
    $cb.Tag       = $item
    $cb.IsChecked = $item.Marcado
    $cb.Style     = $win.FindResource('Toggle')
    if     ($PastasStd -contains $item.Id) { [void]$ui.pnlPastas.Children.Add($cb) }
    elseif ($IdsNav    -contains $item.Id) { [void]$ui.pnlNav.Children.Add($cb) }
    else                                   { [void]$ui.pnlExtras.Children.Add($cb) }
    $script:Checks += $cb
}

# janela
$arrastar = { try { $win.DragMove() } catch { } }
$ui.sidebar.Add_MouseLeftButtonDown($arrastar)
$ui.titleBar.Add_MouseLeftButtonDown($arrastar)
$ui.btnMin.Add_Click({ $win.WindowState = 'Minimized' })
$ui.btnX.Add_Click({ $win.Close() })
$win.Add_Closing({
    if ($script:Rodando) {
        $_.Cancel = $true
        Show-Erro 'Aguarde a cópia terminar antes de fechar.'
    }
})

# passo 1
$ui.btnAtualizar.Add_Click({ Carregar-Origens })
$ui.lstOrigem.Add_MouseDoubleClick({ if ($ui.lstOrigem.SelectedItem) { Sugerir-Usuario; Ir-Para 2 } })

# passo 2
$ui.rbNova.Add_Checked({ $ui.pnlNova.Visibility = 'Visible'; $ui.pnlExistente.Visibility = 'Collapsed' })
$ui.rbExistente.Add_Checked({ $ui.pnlNova.Visibility = 'Collapsed'; $ui.pnlExistente.Visibility = 'Visible' })
$ui.chkTrocar.Add_Checked({ $ui.chkNaoExpira.IsChecked = $false })
$ui.chkNaoExpira.Add_Checked({ $ui.chkTrocar.IsChecked = $false })

# passo 3
$ui.btnTodos.Add_Click({ foreach ($c in $script:Checks) { $c.IsChecked = $true } })
$ui.btnNenhum.Add_Click({ foreach ($c in $script:Checks) { $c.IsChecked = $false } })

# passo 4
$ui.btnLogs.Add_Click({
    if (-not (Test-Path -LiteralPath $LogDir)) { New-Item -ItemType Directory -Path $LogDir | Out-Null }
    Start-Process explorer.exe $LogDir
})
$ui.btnOutro.Add_Click({ Reiniciar })

# navegação
$ui.btnVoltar.Add_Click({ if ($script:Passo -gt 1) { Ir-Para ($script:Passo - 1) } })
$ui.btnAvancar.Add_Click({
    if ($script:Concluido) { $win.Close(); return }
    switch ($script:Passo) {
        1 {
            if (-not $ui.lstOrigem.SelectedItem) { Show-Erro 'Selecione um perfil de origem.'; return }
            Sugerir-Usuario
            Ir-Para 2
        }
        2 {
            $erro = Validar-Destino
            if ($erro) { Show-Erro $erro; return }
            Ir-Para 3
        }
        3 {
            if (-not ($script:Checks | Where-Object { $_.IsChecked })) { Show-Erro 'Marque pelo menos um item.'; return }
            Montar-Resumo
            Ir-Para 4
        }
        4 { Iniciar-Migracao }
    }
})

$win.Add_Loaded({
    Carregar-Origens
    Carregar-Destinos
    Ir-Para 1
})

[void]$win.ShowDialog()
